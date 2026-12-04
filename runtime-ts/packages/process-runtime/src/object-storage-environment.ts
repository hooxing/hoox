import {
  booleanEnvironmentField,
  stringEnvironmentField,
  urlEnvironmentField,
} from "./environment.js";

/** 各进程共享的 S3 字段；不包含公网端点，不解析 Provider 默认值。 */
export function objectStorageEnvironmentFields<TConditionalWrite extends string>(
  parseConditionalWrite: (value: string) => TConditionalWrite,
) {
  return {
    S3_ENDPOINT: urlEnvironmentField(),
    S3_BUCKET: stringEnvironmentField({ maxLength: 255 }),
    S3_REGION: stringEnvironmentField({ maxLength: 128 }),
    S3_ACCESS_KEY_ID: stringEnvironmentField({ secret: true, maxLength: 1_024 }),
    S3_SECRET_ACCESS_KEY: stringEnvironmentField({ secret: true, maxLength: 4_096 }),
    S3_FORCE_PATH_STYLE: booleanEnvironmentField(),
    S3_CONDITIONAL_WRITE: {
      ...stringEnvironmentField({ requiredIn: [] }),
      parse: parseConditionalWrite,
    },
  };
}
