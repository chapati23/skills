import { defineConfig } from "vitest/config";

// Seeded by ci-setup. This file now belongs to the repo.
// Vitest 3.2 and later read named projects from `test.projects`.
// The mise tasks `test` and `test-integration` select them with `--project`.
// Each task passes its own reporters and `--outputFile.junit` path for the test baseline,
// so this file needs no reporters setting.
// Vitest does not read .gitignore: the excludes skip agent worktrees under .claude/ too.
// The include patterns match *.test.* only. Playwright's own files are named *.spec.ts (its
// default is tests/example.spec.ts), and Vitest must not run them. To run Vitest specs with
// the *.spec.* name, narrow the pattern to a folder that holds no Playwright spec.
export default defineConfig({
	test: {
		projects: [
			{
				extends: true,
				test: {
					name: "unit",
					include: ["**/*.test.{ts,tsx,js,jsx}"],
					exclude: [
						"**/node_modules/**",
						"**/dist/**",
						"**/.claude/**",
						"**/.git/**",
						"**/*.int.test.*",
						"tests/integration/**",
						"e2e/**",
					],
				},
			},
			{
				extends: true,
				test: {
					name: "integration",
					include: [
						"**/*.int.test.{ts,tsx,js,jsx}",
						"tests/integration/**/*.test.{ts,tsx,js,jsx}",
					],
					exclude: [
						"**/node_modules/**",
						"**/dist/**",
						"**/.claude/**",
						"**/.git/**",
					],
				},
			},
		],
	},
});
