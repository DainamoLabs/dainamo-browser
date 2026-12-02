import { defineConfig } from '@playwright/test'

/** GitHub Actions sets `CI=true`; anything else is a local run. */
const onCi = process.env.CI === 'true'

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  // CI: progress in the log, failures as annotations, and an HTML report that the workflow
  // uploads with the traces when a run fails (.github/workflows/ci.yml).
  reporter: onCi ? [['list'], ['github'], ['html', { open: 'never' }]] : 'list',
  // CI only: one retry absorbs a shared runner's stall (D-093); a test that needed it is
  // reported as "flaky" (listed in the log and the GitHub annotations), never hidden.
  // Local runs never retry.
  retries: onCi ? 1 : 0,
  use: {
    // On CI the first failed attempt keeps its trace even when the retry passes (the job
    // uploads test-results/ after every run).
    trace: onCi ? 'retain-on-first-failure' : 'retain-on-failure',
  },
})
