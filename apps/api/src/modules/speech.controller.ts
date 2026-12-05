import {
  BadRequestException, Body, Controller, Get, Headers, Inject, Param, Post, Res, StreamableFile
} from "@nestjs/common";
import type { Response } from "express";
import {
  createAvatarProfileSchema, requestAvatarSpeechSchema, transcribeAudioSchema
} from "@warm/contracts";
import { CurrentUser } from "../auth/current-user.decorator.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";
import { SpeechService } from "./speech.service.js";

function validationError(message: string): never {
  throw new BadRequestException(message);
}

@Controller("elder")
export class SpeechController {
  constructor(@Inject(SpeechService) private readonly speech: SpeechService) {}

  @Get("speech/preflight")
  preflight(@CurrentUser() user: AuthenticatedUser) {
    return this.speech.preflight(user);
  }

  @Post("profiles/:id/asr")
  async transcribe(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() body: unknown) {
    const parsed = transcribeAudioSchema.safeParse(body);
    if (!parsed.success) validationError("ASR 输入不符合 transcribeAudioSchema");
    return this.speech.transcribe(user, id, parsed.data);
  }

  @Get("profiles/:id/artifacts")
  artifacts(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.speech.listArtifacts(user, id);
  }

  @Get("artifacts/:id/audio")
  async audio(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string,
    @Res({ passthrough: true }) response: Response
  ) {
    const audio = await this.speech.readArtifactAudio(user, id);
    response.setHeader("Cache-Control", "no-store, max-age=0");
    response.setHeader("Pragma", "no-cache");
    response.setHeader("Expires", "0");
    return new StreamableFile(audio.stream, {
      type: "audio/wav",
      length: audio.sizeBytes,
      disposition: `inline; filename="speech-${audio.id}.wav"`
    });
  }

  @Post("profiles/:id/avatars/challenge")
  challenge(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.speech.challenge(user, id);
  }

  @Post("profiles/:id/avatars")
  async createAvatar(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string,
    @Body() body: unknown,
    @Headers("x-voice-challenge-token") token: string | undefined
  ) {
    const parsed = createAvatarProfileSchema.safeParse(body);
    if (!parsed.success) validationError("Avatar 输入不符合 createAvatarProfileSchema");
    if (!token) validationError("缺少 x-voice-challenge-token 请求头");
    return this.speech.createAvatar(user, id, parsed.data, token);
  }

  @Get("profiles/:id/avatars")
  avatars(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.speech.listAvatars(user, id);
  }

  @Post("avatars/:id/revoke")
  revoke(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.speech.revokeAvatar(user, id);
  }

  @Post("profiles/:id/tts")
  async tts(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() body: unknown) {
    const parsed = requestAvatarSpeechSchema.safeParse(body);
    if (!parsed.success) validationError("TTS 输入不符合 requestAvatarSpeechSchema");
    return this.speech.requestSpeech(user, id, parsed.data);
  }
}
