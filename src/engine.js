// Teljes keresés egy hívásban, szerveroldalon (tesztekhez és parancssori használathoz).
// A webapp ugyanezt két lépésben csinálja: /api/plan a szerveren, runPlan a böngészőben.

import { buildPlan } from './plan.js';
import { fetchText } from './net.js';
import { runPlan } from '../public/lib/engine.js';

export async function findCodes(input, opts = {}) {
  const started = Date.now();
  const { fetchPage = (t, o) => fetchText(t.url, o), deadlineMs = 20000, concurrency = 6, ...planOpts } = opts;
  const plan = await buildPlan(input, planOpts);
  const { results, sources } = await runPlan(plan, { fetchPage, deadlineMs, concurrency });
  return { site: plan.site, results, sources, warnings: plan.warnings, tookMs: Date.now() - started };
}
