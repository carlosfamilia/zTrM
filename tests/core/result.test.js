/**
 * tests/core/result.test.js — Unit tests for the Result class.
 */

import { describe, expect, it, vi } from "vitest";
import Result from '../../src/core/result.js';

describe("Result", () => {
  describe("Result.ok()", () => {
    it("creates an Ok result containing the supplied value", () => {
      const result = Result.ok({ id: 1 });

      expect(result.isOk()).toBe(true);
      expect(result.isErr()).toBe(false);
      expect(result.value()).toEqual({ id: 1 });
    });

    it("supports falsy success values", () => {
      expect(Result.ok(0).value()).toBe(0);
      expect(Result.ok("").value()).toBe("");
      expect(Result.ok(false).value()).toBe(false);
      expect(Result.ok(null).value()).toBeNull();
      expect(Result.ok(undefined).value()).toBeUndefined();
    });
  });

  describe("Result.error()", () => {
    it("creates an Err result containing the supplied error", () => {
      const error = new Error("Something failed");
      const result = Result.error(error);

      expect(result.isOk()).toBe(false);
      expect(result.isErr()).toBe(true);
      expect(result.error()).toBe(error);
    });

    it("preserves non-Error values", () => {
      const result = Result.error("failure");

      expect(result.isErr()).toBe(true);
      expect(result.error()).toBe("failure");
    });
  });

  describe("value()", () => {
    it("returns the value for an Ok result", () => {
      expect(Result.ok(42).value()).toBe(42);
    });

    it("throws when called on an Err result", () => {
      const result = Result.error(new Error("failure"));

      expect(() => result.value()).toThrow(
        "Called `.value()` on an Err result",
      );
    });
  });

  describe("error()", () => {
    it("returns the error for an Err result", () => {
      const error = new Error("failure");

      expect(Result.error(error).error()).toBe(error);
    });

    it("throws when called on an Ok result", () => {
      const result = Result.ok("success");

      expect(() => result.error()).toThrow(
        "Called `.error()` on an Ok result",
      );
    });
  });

  describe("map()", () => {
    it("maps the value of an Ok result", () => {
      const result = Result.ok(4).map((value) => value * 2);

      expect(result.isOk()).toBe(true);
      expect(result.value()).toBe(8);
    });

    it("returns a new Ok result", () => {
      const original = Result.ok(4);
      const mapped = original.map((value) => value * 2);

      expect(mapped).not.toBe(original);
      expect(original.value()).toBe(4);
      expect(mapped.value()).toBe(8);
    });

    it("does not call the mapping function for an Err result", () => {
      const error = new Error("failure");
      const fn = vi.fn();
      const original = Result.error(error);

      const result = original.map(fn);

      expect(fn).not.toHaveBeenCalled();
      expect(result).toBe(original);
      expect(result.error()).toBe(error);
    });

    it("propagates errors thrown by the mapping function", () => {
      const result = Result.ok(4);
      const thrownError = new Error("mapping failed");

      expect(() =>
        result.map(() => {
          throw thrownError;
        }),
      ).toThrow(thrownError);
    });
  });

  describe("mapError()", () => {
    it("maps the error of an Err result", () => {
      const result = Result.error(new Error("failure")).mapError(
        (error) => new Error(`Wrapped: ${error.message}`),
      );

      expect(result.isErr()).toBe(true);
      expect(result.error()).toBeInstanceOf(Error);
      expect(result.error().message).toBe("Wrapped: failure");
    });

    it("returns a new Err result", () => {
      const originalError = new Error("failure");
      const original = Result.error(originalError);
      const mapped = original.mapError(
        (error) => new Error(`Wrapped: ${error.message}`),
      );

      expect(mapped).not.toBe(original);
      expect(original.error()).toBe(originalError);
      expect(mapped.error()).not.toBe(originalError);
    });

    it("does not call the mapping function for an Ok result", () => {
      const fn = vi.fn();
      const original = Result.ok("success");

      const result = original.mapError(fn);

      expect(fn).not.toHaveBeenCalled();
      expect(result).toBe(original);
      expect(result.value()).toBe("success");
    });

    it("propagates errors thrown by the error mapping function", () => {
      const result = Result.error(new Error("failure"));
      const thrownError = new Error("mapping failed");

      expect(() =>
        result.mapError(() => {
          throw thrownError;
        }),
      ).toThrow(thrownError);
    });
  });

  describe("chain()", () => {
    it("flat-maps an Ok result", () => {
      const result = Result.ok(5).chain((value) => Result.ok(value * 2));

      expect(result.isOk()).toBe(true);
      expect(result.value()).toBe(10);
    });

    it("can convert an Ok result into an Err result", () => {
      const error = new Error("validation failed");

      const result = Result.ok(5).chain(() => Result.error(error));

      expect(result.isErr()).toBe(true);
      expect(result.error()).toBe(error);
    });

    it("does not call the chaining function for an Err result", () => {
      const error = new Error("failure");
      const fn = vi.fn();
      const original = Result.error(error);

      const result = original.chain(fn);

      expect(fn).not.toHaveBeenCalled();
      expect(result).toBe(original);
    });

    it("returns the callback result without additional wrapping", () => {
      const chainedResult = Result.ok("done");

      const result = Result.ok(1).chain(() => chainedResult);

      expect(result).toBe(chainedResult);
    });

    it("propagates errors thrown by the chaining function", () => {
      const thrownError = new Error("chain failed");

      expect(() =>
        Result.ok(1).chain(() => {
          throw thrownError;
        }),
      ).toThrow(thrownError);
    });
  });

  describe("tap()", () => {
    it("executes a side effect for an Ok result", () => {
      const fn = vi.fn();
      const original = Result.ok({ id: 1 });

      const result = original.tap(fn);

      expect(fn).toHaveBeenCalledOnce();
      expect(fn).toHaveBeenCalledWith({ id: 1 });
      expect(result).toBe(original);
    });

    it("does not execute the side effect for an Err result", () => {
      const fn = vi.fn();
      const original = Result.error(new Error("failure"));

      const result = original.tap(fn);

      expect(fn).not.toHaveBeenCalled();
      expect(result).toBe(original);
    });

    it("propagates errors thrown by the side-effect function", () => {
      const thrownError = new Error("tap failed");

      expect(() =>
        Result.ok(1).tap(() => {
          throw thrownError;
        }),
      ).toThrow(thrownError);
    });
  });

  describe("tapError()", () => {
    it("executes a side effect for an Err result", () => {
      const error = new Error("failure");
      const fn = vi.fn();
      const original = Result.error(error);

      const result = original.tapError(fn);

      expect(fn).toHaveBeenCalledOnce();
      expect(fn).toHaveBeenCalledWith(error);
      expect(result).toBe(original);
    });

    it("does not execute the side effect for an Ok result", () => {
      const fn = vi.fn();
      const original = Result.ok("success");

      const result = original.tapError(fn);

      expect(fn).not.toHaveBeenCalled();
      expect(result).toBe(original);
    });

    it("propagates errors thrown by the side-effect function", () => {
      const thrownError = new Error("tapError failed");

      expect(() =>
        Result.error(new Error("failure")).tapError(() => {
          throw thrownError;
        }),
      ).toThrow(thrownError);
    });
  });

  describe("toString()", () => {
    it.each([
      [42, "Ok(42)"],
      ["success", 'Ok("success")'],
      [true, "Ok(true)"],
      [null, "Ok(null)"],
      [{ id: 1 }, 'Ok({"id":1})'],
      [[1, 2], "Ok([1,2])"],
    ])("formats Ok(%o) as %s", (value, expected) => {
      expect(Result.ok(value).toString()).toBe(expected);
    });

    it("formats an Error result using its message", () => {
      expect(Result.error(new Error("failure")).toString()).toBe(
        "Err(failure)",
      );
    });

    it.each([
      ["failure", "Err(failure)"],
      [404, "Err(404)"],
      [null, "Err(null)"],
      [undefined, "Err(undefined)"],
    ])("formats Err(%o) as %s", (error, expected) => {
      expect(Result.error(error).toString()).toBe(expected);
    });
  });

  describe("composition", () => {
    it("supports chaining map and tap operations on Ok results", () => {
      const sideEffect = vi.fn();

      const result = Result.ok(2)
        .map((value) => value + 1)
        .tap(sideEffect)
        .chain((value) => Result.ok(value * 10));

      expect(sideEffect).toHaveBeenCalledWith(3);
      expect(result.value()).toBe(30);
    });

    it("short-circuits success operations after an Err result", () => {
      const mapFn = vi.fn();
      const chainFn = vi.fn();
      const tapFn = vi.fn();
      const error = new Error("failure");

      const result = Result.error(error)
        .map(mapFn)
        .tap(tapFn)
        .chain(chainFn);

      expect(mapFn).not.toHaveBeenCalled();
      expect(tapFn).not.toHaveBeenCalled();
      expect(chainFn).not.toHaveBeenCalled();
      expect(result.error()).toBe(error);
    });
  });
});