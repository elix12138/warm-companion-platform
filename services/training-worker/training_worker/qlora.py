from __future__ import annotations

import gc
import json
import math
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

from .cancellation import CancellationToken, TrainingInterrupted
from .contract import TrainingTask
from .io_utils import atomic_write_text, sha256_file
from .state import WorkerState


def _primitive_metrics(value: dict[str, Any]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, item in value.items():
        if isinstance(item, bool) or isinstance(item, str) or isinstance(item, int):
            result[key] = item
        elif isinstance(item, float) and math.isfinite(item):
            result[key] = item
    return result


def _valid_adapter(path: Path) -> bool:
    return (path / "adapter_config.json").is_file() and (
        (path / "adapter_model.safetensors").is_file() or (path / "adapter_model.bin").is_file()
    )


def _valid_gguf(path: Path) -> bool:
    try:
        if not path.is_file() or path.stat().st_size <= 4:
            return False
        with path.open("rb") as handle:
            return handle.read(4) == b"GGUF"
    except OSError:
        return False


def _resume_checkpoint(task: TrainingTask, state: WorkerState) -> Path | None:
    name = state.resume.get("checkpoint")
    if not isinstance(name, str):
        return None
    checkpoint = task.output_dir / "checkpoints" / name
    try:
        checkpoint.resolve(strict=True).relative_to(task.output_dir)
    except (OSError, ValueError):
        return None
    return checkpoint if (checkpoint / "trainer_state.json").is_file() else None


def _run_converter(converter: Path, merged_dir: Path, output: Path, token: CancellationToken) -> None:
    command = [
        sys.executable,
        str(converter),
        str(merged_dir),
        "--outfile",
        str(output),
        "--outtype",
        "f16",
    ]
    process = subprocess.Popen(command, shell=False)
    try:
        while True:
            try:
                code = process.wait(timeout=0.2)
                break
            except subprocess.TimeoutExpired:
                if token.cancelled:
                    process.terminate()
                    try:
                        process.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait()
                    raise TrainingInterrupted(token.reason)
        if code != 0:
            raise RuntimeError(f"llama.cpp GGUF 转换器退出码为 {code}")
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()


def _finish_artifact(
    task: TrainingTask,
    state: WorkerState,
    artifact_path: Path,
    metrics: dict[str, Any],
) -> dict[str, Any]:
    artifact_hash = sha256_file(artifact_path)
    if state.resume.get("artifactSha256") not in (None, artifact_hash):
        raise RuntimeError("恢复产物 SHA-256 与状态文件不一致")
    state.resume["artifactSha256"] = artifact_hash
    state.save("artifact_ready", True)
    modelfile_path = task.output_dir / "Modelfile"
    modelfile = f"FROM {artifact_path}\nPARAMETER num_ctx {task.config['maxSeqLength']}\n"
    atomic_write_text(modelfile_path, modelfile)
    return {
        "baseModelDigest": None,
        "candidateTag": task.candidate_tag,
        "artifactPath": str(artifact_path),
        "artifactSha256": artifact_hash,
        "modelfilePath": str(modelfile_path),
        "modelfileSha256": sha256_file(modelfile_path),
        "metrics": metrics,
    }


def run_qlora(
    task: TrainingTask,
    state: WorkerState,
    token: CancellationToken,
    preflight: dict[str, Any],
) -> dict[str, Any]:
    """仅执行本地真实 QLoRA；本函数没有任何模拟训练或模拟 GGUF 分支。"""
    token.raise_if_cancelled()
    artifact_path = task.output_dir / "candidate.gguf"
    previous_artifact_hash = state.resume.get("artifactSha256")
    if (
        isinstance(previous_artifact_hash, str)
        and _valid_gguf(artifact_path)
        and sha256_file(artifact_path) == previous_artifact_hash
    ):
        return _finish_artifact(task, state, artifact_path, {"artifactResumed": True})

    from accelerate import __version__ as _accelerate_version  # noqa: F401
    import torch
    from datasets import Dataset
    from peft import LoraConfig, PeftModel, get_peft_model, prepare_model_for_kbit_training
    from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig, TrainerCallback
    from trl import SFTConfig, SFTTrainer

    model_path = Path(preflight["baseModel"]["path"])
    adapter_dir = task.output_dir / "adapter"
    merged_dir = task.output_dir / "merged-model"
    checkpoints_dir = task.output_dir / "checkpoints"
    token.raise_if_cancelled()

    tokenizer = AutoTokenizer.from_pretrained(
        str(model_path), local_files_only=True, trust_remote_code=False, use_fast=True
    )
    if tokenizer.pad_token is None:
        if tokenizer.eos_token is None:
            raise RuntimeError("基模型 tokenizer 缺少 EOS/PAD token")
        tokenizer.pad_token = tokenizer.eos_token

    metrics: dict[str, Any] = {}
    resume_checkpoint = _resume_checkpoint(task, state)
    adapter_ready = state.resume.get("adapterReady") is True and _valid_adapter(adapter_dir)
    if state.resume.get("adapterReady") is True and not adapter_ready:
        raise RuntimeError("状态声明 adapter 已完成，但真实 adapter 制品缺失或无效")

    if not adapter_ready:
        train_rows = [
            {"prompt": sample["prompt"], "response": sample["response"]}
            for sample in task.dataset_version["train"]
        ]
        validation_rows = [
            {"prompt": sample["prompt"], "response": sample["response"]}
            for sample in task.dataset_version["validation"]
        ]
        train_dataset = Dataset.from_list(train_rows)
        validation_dataset = Dataset.from_list(validation_rows) if validation_rows else None

        def format_sample(sample: dict[str, str]) -> str:
            return (
                f"用户：{sample['prompt']}\n助手：{sample['response']}"
                f"{tokenizer.eos_token or ''}"
            )

        compute_dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
        quantization = BitsAndBytesConfig(
            load_in_4bit=True,
            bnb_4bit_quant_type="nf4",
            bnb_4bit_use_double_quant=True,
            bnb_4bit_compute_dtype=compute_dtype,
        )
        base_model = AutoModelForCausalLM.from_pretrained(
            str(model_path),
            quantization_config=quantization,
            device_map={"": torch.cuda.current_device()},
            local_files_only=True,
            trust_remote_code=False,
            torch_dtype=compute_dtype,
        )
        base_model.config.use_cache = False
        base_model = prepare_model_for_kbit_training(base_model, use_gradient_checkpointing=True)
        lora = LoraConfig(
            r=task.config["loraRank"],
            lora_alpha=task.config["loraRank"] * 2,
            lora_dropout=0.05,
            bias="none",
            task_type="CAUSAL_LM",
            target_modules="all-linear",
        )
        peft_model = get_peft_model(base_model, lora)

        class InterruptAndCheckpointCallback(TrainerCallback):
            def on_train_begin(self, args, trainer_state, control, **kwargs):
                token.raise_if_cancelled()
                return control

            def on_step_end(self, args, trainer_state, control, **kwargs):
                if token.cancelled:
                    control.should_save = True
                    control.should_training_stop = True
                return control

            def on_save(self, args, trainer_state, control, **kwargs):
                checkpoint = checkpoints_dir / f"checkpoint-{trainer_state.global_step}"
                if trainer_state.global_step > 0 and (checkpoint / "trainer_state.json").is_file():
                    state.resume["checkpoint"] = checkpoint.name
                    state.save("training", True)
                return control

        training_args = SFTConfig(
            output_dir=str(checkpoints_dir),
            per_device_train_batch_size=task.config["batchSize"],
            per_device_eval_batch_size=1,
            gradient_accumulation_steps=task.config["gradientAccumulationSteps"],
            learning_rate=task.config["learningRate"],
            num_train_epochs=task.config["epochs"],
            max_seq_length=task.config["maxSeqLength"],
            packing=False,
            logging_steps=1,
            save_strategy="steps",
            save_steps=50,
            save_total_limit=2,
            save_safetensors=True,
            eval_strategy="no",
            optim="paged_adamw_8bit",
            gradient_checkpointing=True,
            gradient_checkpointing_kwargs={"use_reentrant": False},
            bf16=compute_dtype == torch.bfloat16,
            fp16=compute_dtype == torch.float16,
            report_to=[],
            disable_tqdm=True,
            dataset_num_proc=1,
            seed=42,
            data_seed=42,
        )
        trainer = SFTTrainer(
            model=peft_model,
            args=training_args,
            train_dataset=train_dataset,
            eval_dataset=validation_dataset,
            processing_class=tokenizer,
            formatting_func=format_sample,
            callbacks=[InterruptAndCheckpointCallback()],
        )
        state.save("training", True)
        train_output = trainer.train(
            resume_from_checkpoint=str(resume_checkpoint) if resume_checkpoint is not None else None
        )
        token.raise_if_cancelled()
        if trainer.state.global_step < 1:
            raise RuntimeError("Trainer 未执行任何真实训练步，拒绝生成候选")
        metrics = _primitive_metrics(dict(train_output.metrics))
        metrics.update({
            "globalStep": trainer.state.global_step,
            "resumedFromCheckpoint": resume_checkpoint is not None,
        })
        trainer.save_model(str(adapter_dir))
        if not _valid_adapter(adapter_dir):
            raise RuntimeError("PEFT 未生成真实 adapter 制品")
        state.resume["adapterReady"] = True
        state.resume["artifactSha256"] = None
        state.save("adapter_ready", True)
        del trainer, peft_model, base_model
        gc.collect()
        torch.cuda.empty_cache()
    else:
        metrics = {"adapterResumed": True}

    token.raise_if_cancelled()
    state.save("merging", True)
    # 量化训练模型不直接 merge；重新从本地加载未量化基座，再合并真实 adapter。
    merge_base = AutoModelForCausalLM.from_pretrained(
        str(model_path),
        device_map="cpu",
        local_files_only=True,
        trust_remote_code=False,
        torch_dtype=torch.float16,
        low_cpu_mem_usage=True,
    )
    merged_model = PeftModel.from_pretrained(merge_base, str(adapter_dir))
    merged_model = merged_model.merge_and_unload()
    merged_model.save_pretrained(str(merged_dir), safe_serialization=True)
    tokenizer.save_pretrained(str(merged_dir))
    del merged_model, merge_base
    gc.collect()
    if not any(merged_dir.glob("*.safetensors")):
        raise RuntimeError("合并后的本地模型没有 safetensors 权重")

    token.raise_if_cancelled()
    state.save("exporting", True)
    converter = Path(preflight["converter"]["path"])
    temporary_artifact = task.output_dir / f".candidate-{os.getpid()}.tmp.gguf"
    temporary_artifact.unlink(missing_ok=True)
    if artifact_path.exists():
        artifact_path.unlink()
    try:
        _run_converter(converter, merged_dir, temporary_artifact, token)
        token.raise_if_cancelled()
        if not _valid_gguf(temporary_artifact):
            raise RuntimeError("转换器未生成有效 GGUF 文件")
        os.replace(temporary_artifact, artifact_path)
    finally:
        temporary_artifact.unlink(missing_ok=True)
    metrics["artifactResumed"] = False
    return _finish_artifact(task, state, artifact_path, metrics)
