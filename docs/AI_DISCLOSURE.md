# AI-Assisted Development Disclosure

This repository was engineered with AI-assisted software development tools for architecture design, full-stack TypeScript implementation, unit test authoring, and documentation generation.

- All deterministic financial validation rules (`src/lib/validation.ts`) and cross-document comparison routines (`src/lib/crossVerify.ts`) execute locally with pure numeric logic and are covered by automated unit tests (`node:test`).
- All runtime performance metrics, 1,000-page PDF parsing throughput, format handling outcomes, and AI field extraction accuracy scores in [`docs/EVALUATION_REPORT.md`](EVALUATION_REPORT.md) were measured directly by executing `scripts/evaluate.ts` against real generated document fixtures and the live Gemini API. No metrics were fabricated or simulated.
- Human reviewers should verify final accounting outputs and resolve flagged manual-review records before downstream financial posting.
