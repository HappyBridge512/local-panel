export class AppError extends Error {
  statusCode: number;
  code: string;
  constructor(code: string, statusCode = 400) {
    super(code);
    this.code = code;
    this.statusCode = statusCode;
  }
}
