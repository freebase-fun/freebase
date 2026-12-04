import { FilterParseError } from '@freebase-fun/filters';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { AppError, mapDatabaseError, type ApiErrorBody } from '../errors/app-error.js';

export const notFoundHandler: RequestHandler = (_req, res) => {
  const body: ApiErrorBody = {
    error: {
      code: 'NOT_FOUND',
      message: 'Resource not found',
    },
  };
  res.status(404).json(body);
};

export const errorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }

  let appError: AppError;

  if (err instanceof AppError) {
    appError = err;
  } else if (err instanceof FilterParseError) {
    appError = new AppError('INVALID_FILTER', err.message, { path: err.path });
  } else if (isPayloadTooLargeError(err)) {
    appError = new AppError(
      'LIMIT_EXCEEDED',
      'Request body exceeds maximum allowed size',
    );
  } else if (err instanceof URIError) {
    appError = new AppError('BAD_REQUEST', 'Malformed request URI');
  } else if (isBodyParserSyntaxError(err)) {
    appError = new AppError('BAD_REQUEST', 'Request body contains invalid JSON');
  } else {
    appError = mapDatabaseError(err);
  }

  const body: ApiErrorBody = {
    error: {
      code: appError.code,
      message: appError.message,
      ...(appError.details ? { details: appError.details } : {}),
    },
  };

  res.status(appError.status).json(body);
};

function isPayloadTooLargeError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) {
    return false;
  }
  const record = err as Record<string, unknown>;
  return (
    record.status === 413 ||
    record.statusCode === 413 ||
    record.type === 'entity.too.large'
  );
}

function isBodyParserSyntaxError(err: unknown): boolean {
  if (!(err instanceof SyntaxError)) {
    return false;
  }
  const record = err as unknown as Record<string, unknown>;
  return (
    record.status === 400 ||
    record.statusCode === 400 ||
    record.type === 'entity.parse.failed'
  );
}
