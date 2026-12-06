export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function requireCondition(value: unknown, message: string, status = 409): asserts value {
  if (!value) throw new HttpError(status, message);
}
