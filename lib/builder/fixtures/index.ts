// Synthetic drafts for the builder's tests and its fixture preview (app/build).
// Every person, address and link here is made up (example.org, example.com,
// 555 numbers); none is a real profile.
import complete from "./complete.json";
import sparse from "./sparse.json";
import conflicting from "./conflicting.json";

export const FIXTURES = { complete, sparse, conflicting } as const;
export type FixtureName = keyof typeof FIXTURES;
export const FIXTURE_NAMES = Object.keys(FIXTURES) as FixtureName[];
