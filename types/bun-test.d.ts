type BunTestFn = () => void | Promise<void>;
type Matcher<T> = {
  not: Matcher<T>;
  toBe(expected: T): void;
  toEqual(expected: T): void;
  toBeGreaterThan(expected: number): void;
  toBeDefined(): void;
  toBeNull(): void;
  toMatch(expected: RegExp | string): void;
  toBeTruthy(): void;
};

declare module "bun:test" {
  export function describe(name: string, fn: BunTestFn): void;
  export function it(name: string, fn: BunTestFn): void;
  export function expect<T>(value: T): Matcher<T>;
}
