import pino, { type DestinationStream, type Logger } from "pino";

export const DEFAULT_REDACT_PATHS: readonly string[] = [
  "req.headers.authorization",
  "req.headers.cookie",
  'req.headers["x-api-key"]',
  'res.headers["set-cookie"]',
  "password",
  "passwordHash",
  "apiKey",
  "secret",
  "token",
  "refreshToken",
  "accessToken",
  "encryptedSecret",
  "encryptedDek",
  "dek",
  "masterKey",
  "totpSecret",
  "manualSecret",
  "recoveryCode",
  "recoveryCodes",
  "challengeToken",
  "resetToken",
  "verificationToken",
  "idToken",
  "clientSecret",
  "webhookSecret",
  "*.password",
  "*.passwordHash",
  "*.apiKey",
  "*.secret",
  "*.token",
  "*.refreshToken",
  "*.accessToken",
  "*.encryptedSecret",
  "*.encryptedDek",
  "*.dek",
  "*.masterKey",
  "*.totpSecret",
  "*.manualSecret",
  "*.recoveryCode",
  "*.recoveryCodes",
  "*.challengeToken",
  "*.resetToken",
  "*.verificationToken",
  "*.idToken",
  "*.clientSecret",
  "*.webhookSecret",
];

export interface LoggerOptions {
  readonly level?: string;
  readonly service?: string;
  readonly environment?: string;
  readonly stream?: DestinationStream;
}

export const createLogger = (options: LoggerOptions = {}): Logger => {
  const pinoOptions = {
    level: options.level ?? "info",
    base: {
      service: options.service ?? "nexvision-api",
      env: options.environment ?? "development",
    },
    redact: {
      paths: [...DEFAULT_REDACT_PATHS],
      censor: "[REDACTED]",
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  };

  return options.stream ? pino(pinoOptions, options.stream) : pino(pinoOptions);
};

export type AppLogger = Logger;
