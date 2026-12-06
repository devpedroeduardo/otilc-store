import { Catch, HttpException, type ArgumentsHost } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { reportError } from './sentry';

/**
 * Manda ao Sentry as respostas 5xx (exceção não tratada ou `HttpException` 5xx), com a tag
 * `correlation_id`. 4xx não vai. A resposta é a do filtro padrão do Nest: o corpo não muda.
 */
@Catch()
export class SentryExceptionFilter extends BaseExceptionFilter {
  override catch(exception: unknown, host: ArgumentsHost): void {
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    if (status >= 500 && host.getType() === 'http') {
      const { id } = host.switchToHttp().getRequest<{ id?: unknown }>();
      reportError(exception, typeof id === 'string' ? { correlation_id: id } : {});
    }
    super.catch(exception, host);
  }
}
