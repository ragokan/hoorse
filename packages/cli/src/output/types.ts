type OutputFormat = "table" | "json";

export interface OutputOptions {
  format: OutputFormat;
  noColor: boolean;
}

export interface OutputSchema<T> {
  renderHuman: (result: SingleResult<T>, options: OutputOptions) => string;
}

export interface SingleResult<T> {
  type: "single";
  data: T;
  schema: OutputSchema<T>;
}

export interface CommandError {
  code: string;
  message: string;
  details?: unknown;
}
