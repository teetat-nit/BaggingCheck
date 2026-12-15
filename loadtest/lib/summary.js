// End-of-test report: one Markdown table per run (printed and saved) plus the raw k6 JSON.
import { peakRates, TARGETS } from './config.js';

const ms = (v) =>
  v === undefined ? '–' : v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${Math.round(v)} ms`;
const pct = (v) => (v === undefined ? '–' : `${(v * 100).toFixed(2)}%`);

const passed = (metric) => {
  const t = metric?.thresholds;
  if (!t) return undefined;
  return Object.values(t).every((x) => x.ok);
};
const verdict = (ok) => (ok === undefined ? '–' : ok ? 'PASS' : '**FAIL**');

export const summarize = (data, { test, workload: w, runId, baseUrl }) => {
  const m = data.metrics;
  const r = peakRates(w);
  const lines = [
    `# BagCheck load test: ${test} / ${w.name}`,
    '',
    `- Run \`${runId}\` on ${new Date().toISOString()} against ${baseUrl}`,
    `- Workload: ${w.phase}; scale ${w.scale}; ${w.areas} Areas; ${w.lotsPerDay} Lots a day over ${w.activeHours} h`,
    `- Peak model: ${r.savesPerHour.toFixed(0)} saves/h, ${r.readsPerHour.toFixed(0)} report reads/h, ` +
      `${r.exportsPerHour.toFixed(1)} exports/h, ${w.peakUsers} active users`,
    '',
    '| Endpoint | Requests | p95 | p99 | Target p95 | Source | Result |',
    '| --- | ---: | ---: | ---: | ---: | --- | --- |',
  ];
  let allOk = true;
  for (const t of TARGETS) {
    const d = m[`http_req_duration{endpoint:${t.endpoint}}`];
    const count = m[`http_reqs{endpoint:${t.endpoint}}`]?.values?.count ?? 0;
    const ok = count > 0 ? passed(d) : undefined;
    if (ok === false) allOk = false;
    lines.push(
      `| ${t.endpoint} | ${count} | ${count ? ms(d?.values?.['p(95)']) : '–'} | ` +
        `${count ? ms(d?.values?.['p(99)']) : '–'} | ${ms(t.p95)} | ${t.source} | ${verdict(ok)} |`,
    );
  }
  const up = m.upload_5_photos;
  const failed = m.http_req_failed;
  const checks = m.checks;
  for (const metric of [up, failed, checks]) if (passed(metric) === false) allOk = false;
  lines.push(
    '',
    '| Measure | Value | Target | Result |',
    '| --- | ---: | ---: | --- |',
    `| Upload of 5 photos (presign + S3 PUT + confirm), p95 | ${ms(up?.values?.['p(95)'])} | 15 s (SPEC) | ${verdict(up ? passed(up) : undefined)} |`,
    `| Failed requests (unexpected status) | ${pct(failed?.values?.rate)} | < 1% | ${verdict(passed(failed))} |`,
    `| Checks passed | ${pct(checks?.values?.rate)} | > 99% | ${verdict(passed(checks))} |`,
    `| Saves (201) | ${m.saves_ok?.values?.count ?? 0} | | |`,
    `| Stale saves refused with 409 | ${m.conflicts_ok?.values?.count ?? 0} | | |`,
    `| All requests | ${m.http_reqs?.values?.count ?? 0} (${(m.http_reqs?.values?.rate ?? 0).toFixed(2)}/s) | | |`,
    `| S3 PUT p95 | ${ms(m['http_req_duration{endpoint:s3_put}']?.values?.['p(95)'])} | | |`,
    `| Most VUs | ${m.vus_max?.values?.max ?? '–'} | | |`,
    '',
    `**Overall: ${allOk ? 'PASS' : 'FAIL'}**`,
    '',
  );
  const md = lines.join('\n');
  const dir = __ENV.RESULTS_DIR || 'loadtest/results';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const base = `${dir}/${stamp}-${test}-${w.name}-${runId}`;
  return {
    stdout: `\n${md}\n`,
    [`${base}.md`]: md,
    [`${base}.json`]: JSON.stringify(data, null, 2),
  };
};
