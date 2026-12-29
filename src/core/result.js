/**
 * src/core/result.js — Result type for error handling in zTrM.
 *
 * Provides a typed Result wrapper to avoid try/catch overhead and make error
 * handling explicit throughout the codebase.
 */

/**
 * A simple Result type with success/failure semantics.
 *
 * Usage:
 *   const ok = Result.ok(data);
 *   const err = Result.error(new Error("fail"));
 *
 *   if (ok.isOk()) { /* ... *\/ }
 *   ok.map(x => x + 1);
 *   err.mapError(e => new Error("worse: " + e.message));
 */
class Result {
  /**
   * @param {*} value - The success value (for Ok) or error object (for Err).
   * @param {boolean} isOk - Whether this instance represents success.
   */
  constructor(value, isOk) {
    this._value = value;
    this._isOk = isOk;
  }

  /**
   * Create an Ok result.
   * @param {*} value - The success value.
   * @returns {Result} An Ok result.
   */
  static ok(value) {
    return new Result(value, true);
  }

  /**
   * Create an Err result.
   * @param {Error} error - The error object.
   * @returns {Result} An Err result.
   */
  static error(error) {
    return new Result(error, false);
  }

  /**
   * Whether this is an Ok result.
   * @returns {boolean}
   */
  isOk() {
    return this._isOk;
  }

  /**
   * Whether this is an Err result.
   * @returns {boolean}
   */
  isErr() {
    return !this._isOk;
  }

  /**
   * Get the success value. Throws if Err.
   * @returns {*}
   */
  value() {
    if (this._isOk) return this._value;
    throw new Error("Called `.value()` on an Err result");
  }

  /**
   * Get the error value. Throws if Ok.
   * @returns {Error}
   */
  error() {
    if (this._isOk) throw new Error("Called `.error()` on an Ok result");
    return this._value;
  }

  /**
   * Map the success value. Returns Err if this is Err.
   * @param {Function} fn - Mapping function.
   * @returns {Result}
   */
  map(fn) {
    return this._isOk ? Result.ok(fn(this._value)) : this;
  }

  /**
   * Map the error value. Returns Ok if this is Ok.
   * @param {Function} fn - Error mapping function.
   * @returns {Result}
   */
  mapError(fn) {
    return this._isOk ? this : Result.error(fn(this._value));
  }

  /**
   * Flat-map the success value. Returns Err if this is Err.
   * @param {Function} fn - Mapping function that returns a Result.
   * @returns {Result}
   */
  chain(fn) {
    return this._isOk ? fn(this._value) : this;
  }

  /**
   * Execute a side-effect on the success value. Returns this.
   * @param {Function} fn - Side-effect function.
   * @returns {Result}
   */
  tap(fn) {
    if (this._isOk) fn(this._value);
    return this;
  }

  /**
   * Execute a side-effect on the error value. Returns this.
   * @param {Function} fn - Side-effect function.
   * @returns {Result}
   */
  tapError(fn) {
    if (this._isOk) return this;
    fn(this._value);
    return this;
  }

  /**
   * Get a string representation.
   * @returns {string}
   */
  toString() {
    return this._isOk ? `Ok(${JSON.stringify(this._value)})` : `Err(${this._value?.message || this._value})`;
  }
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = Result;
}