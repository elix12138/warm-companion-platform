import * as net from "node:net";
import * as tls from "node:tls";

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean; // 465 用 implicit TLS；587 用 STARTTLS
  username: string;
  password: string;
  fromEmail: string;
  fromName?: string;
}

export interface SmtpSendResult {
  accepted: boolean;
  messageId?: string;
  errorClass?: string;
  errorDetail?: string;
}

const CRLF = "\r\n";

/** 极简 SMTP 客户端：支持 implicit TLS（465）和 STARTTLS（587），AUTH LOGIN。 */
export async function sendSmtpMail(
  config: SmtpConfig,
  toEmail: string,
  subject: string,
  body: string,
  timeoutMs = 15_000
): Promise<SmtpSendResult> {
  const socket = config.secure
    ? tls.connect({ host: config.host, port: config.port })
    : net.connect({ host: config.host, port: config.port });

  socket.setTimeout(timeoutMs);

  const commands: string[] = [];
  let stage: "greeting" | "ehlo" | "starttls" | "tls-ehlo" | "auth-user" | "auth-pass" | "mail-from" | "rcpt-to" | "data" | "body" | "quit" | "closed" = "greeting";
  let resolveFn: ((value: SmtpSendResult) => void) | null = null;
  let rejectFn: ((reason: Error) => void) | null = null;
  let buffered = "";
  let upgraded = false;
  let ehloCount = 0;
  let dataStep: "wait" | "headers" | "body" | "dot" = "wait";
  let currentResult: SmtpSendResult = { accepted: false };

  const result = new Promise<SmtpSendResult>((resolve, reject) => {
    resolveFn = resolve;
    rejectFn = reject;
  });

  const done = (res: SmtpSendResult) => {
    currentResult = res;
    stage = "closed";
    try { socket.end(); } catch { /* ignore */ }
    resolveFn?.(res);
  };

  socket.on("timeout", () => {
    done({ accepted: false, errorClass: "smtp_timeout", errorDetail: "SMTP 连接超时" });
  });
  socket.on("error", (err) => {
    done({ accepted: false, errorClass: "smtp_socket_error", errorDetail: err.message });
  });

  socket.on("data", (chunk) => {
    buffered += chunk.toString("utf8");
    // 按行处理（SMTP 响应以 \r\n 结尾，可能多行带 "-"）
    while (true) {
      const idx = buffered.indexOf(CRLF);
      if (idx === -1) break;
      const line = buffered.slice(0, idx);
      buffered = buffered.slice(idx + 2);
      const code = line.slice(0, 3);
      const sep = line[3];
      const text = line.slice(4);
      // 多行响应（带 "-"）继续读
      if (sep === "-") continue;

      handleResponse(code, text);
    }
  });

  function handleResponse(code: string, text: string) {
    const isOk = code.startsWith("2") || code.startsWith("3"); // 2xx=成功，3xx=中间
    if (!isOk) {
      done({ accepted: false, errorClass: `smtp_${code}`, errorDetail: text });
      return;
    }

    switch (stage) {
      case "greeting":
        send(`EHLO ${config.host}`);
        stage = "ehlo";
        break;
      case "ehlo":
        if (ehloCount === 0) {
          ehloCount++;
          // 非 secure 连接，尝试 STARTTLS
          if (!config.secure && config.port !== 465) {
            send("STARTTLS");
            stage = "starttls";
          } else {
            sendAuth();
          }
        }
        break;
      case "starttls": {
        // 升级 TLS
        const secureSocket = tls.connect({ socket: socket as net.Socket, servername: config.host });
        socket.removeAllListeners("data");
        socket.removeAllListeners("error");
        socket.removeAllListeners("timeout");
        // 重新绑定到 secureSocket
        secureSocket.setTimeout(timeoutMs);
        secureSocket.on("data", (chunk) => {
          buffered += chunk.toString("utf8");
          while (true) {
            const idx = buffered.indexOf(CRLF);
            if (idx === -1) break;
            const line = buffered.slice(0, idx);
            buffered = buffered.slice(idx + 2);
            const code = line.slice(0, 3);
            const sep = line[3];
            const text = line.slice(4);
            if (sep === "-") continue;
            handleResponse(code, text);
          }
        });
        secureSocket.on("error", (err) => done({ accepted: false, errorClass: "smtp_tls_error", errorDetail: err.message }));
        secureSocket.on("timeout", () => done({ accepted: false, errorClass: "smtp_timeout", errorDetail: "TLS 升级超时" }));
        // 替换 socket 引用
        (globalThis as any).__smtpSocket = secureSocket;
        sendOnSocket(secureSocket, `EHLO ${config.host}`);
        stage = "tls-ehlo";
        break;
      }
      case "tls-ehlo":
        sendAuthOnSocket((globalThis as any).__smtpSocket ?? socket);
        break;
      case "auth-user":
        sendOnSocket((globalThis as any).__smtpSocket ?? socket, base64(config.password));
        stage = "auth-pass";
        break;
      case "auth-pass":
        sendOnSocket((globalThis as any).__smtpSocket ?? socket, `MAIL FROM:<${config.fromEmail}>`);
        stage = "mail-from";
        break;
      case "mail-from":
        sendOnSocket((globalThis as any).__smtpSocket ?? socket, `RCPT TO:<${toEmail}>`);
        stage = "rcpt-to";
        break;
      case "rcpt-to":
        sendOnSocket((globalThis as any).__smtpSocket ?? socket, "DATA");
        stage = "data";
        break;
      case "data": {
        // 354 继续，发送邮件内容
        const mail = buildMail(config, toEmail, subject, body);
        sendOnSocket((globalThis as any).__smtpSocket ?? socket, mail + CRLF + ".");
        stage = "body";
        break;
      }
      case "body":
        // 250 成功，提取 message-id
        const msgIdMatch = text.match(/(?:message-?id|queued)\s*[:：]?\s*(.+)/i);
        done({
          accepted: true,
          messageId: msgIdMatch?.[1]?.trim() ?? undefined
        });
        break;
    }
  }

  function send(cmd: string) {
    socket.write(cmd + CRLF);
  }
  function sendOnSocket(sock: net.Socket | tls.TLSSocket, cmd: string) {
    sock.write(cmd + CRLF);
  }
  function sendAuth() {
    const sock = (globalThis as any).__smtpSocket ?? socket;
    sendOnSocket(sock, "AUTH LOGIN");
    stage = "auth-user";
  }
  function sendAuthOnSocket(sock: net.Socket | tls.TLSSocket) {
    sendOnSocket(sock, "AUTH LOGIN");
    stage = "auth-user";
  }

  // 初始等待 greeting
  socket.once("connect", () => {
    // 等待 greeting 由 data 事件处理
  });

  return result;
}

function base64(input: string): string {
  return Buffer.from(input, "utf8").toString("base64");
}

function buildMail(config: SmtpConfig, toEmail: string, subject: string, body: string): string {
  const from = config.fromName
    ? `=?UTF-8?B?${base64(config.fromName)}?= <${config.fromEmail}>`
    : config.fromEmail;
  const headers = [
    `From: ${from}`,
    `To: <${toEmail}>`,
    `Subject: =?UTF-8?B?${base64(subject)}?=`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: 8bit"
  ];
  return headers.join(CRLF) + CRLF + CRLF + body;
}
