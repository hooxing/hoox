import { expect, it } from "vitest";
import { PersistenceError } from "./errors.js";
import {
  mapFeatureGatedPersistenceError,
  UserAppFeatureDisabledError,
} from "./pg-user-app-features.js";

it("保留功能停用异常的身份和功能键", () => {
  const disabled = new UserAppFeatureDisabledError("teams");
  const error = mapFeatureGatedPersistenceError(disabled, "检查团队策略");
  expect(error).toBe(disabled);
  expect(error).toMatchObject({ feature: "teams" });
});

it("其他异常按持久层契约映射，只保留可验证的 SQLSTATE", () => {
  const driverError = Object.assign(new Error("private driver detail"), { code: "23505" });
  const error = mapFeatureGatedPersistenceError(driverError, "检查团队策略");
  expect(error).toBeInstanceOf(PersistenceError);
  expect(error).toMatchObject({ code: "CONFLICT", message: "检查团队策略发生并发冲突" });
  expect(error.cause).toEqual({ code: "23505" });
});
