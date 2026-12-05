import type { LoggerService } from '@nestjs/common';

export type LogSink = (level: string, line: string) => void;

const stdSink: LogSink = (level, line) => {
  (level === 'error' || level === 'fatal' ? process.stderr : process.stdout).write(line + '\n');
};

/**
 * A logger that writes one JSON line per message. It is only ever handed fixed strings, route
 * patterns, status codes and error class names — never bodies, headers, tokens, query strings or URLs.
 * Stacks and non-string messages are dropped.
 */
export class SafeLogger implements LoggerService {
  constructor(private readonly sink: LogSink = stdSink) {}

  private write(level: string, message: unknown, context?: unknown): void {
    const line = JSON.stringify({
      t: new Date().toISOString(),
      level,
      ctx: typeof context === 'string' ? context : undefined,
      msg: typeof message === 'string' ? message : '[non-string message suppressed]',
    });
    this.sink(level, line);
  }

  log(message: unknown, ...rest: unknown[]) {
    this.write('info', message, rest[rest.length - 1]);
  }
  error(message: unknown, ...rest: unknown[]) {
    this.write('error', message, rest[rest.length - 1]);
  }
  warn(message: unknown, ...rest: unknown[]) {
    this.write('warn', message, rest[rest.length - 1]);
  }
  debug() {}
  verbose() {}
  fatal(message: unknown, ...rest: unknown[]) {
    this.write('fatal', message, rest[rest.length - 1]);
  }
}
