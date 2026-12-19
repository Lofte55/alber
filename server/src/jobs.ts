import { refreshDemo } from './demo-refresh.ts';
import type { Db } from './db.ts';
import { collectServices, runReconciliations } from './finance.ts';
import { syncProblems, managersOf } from './problems.ts';
import { buildReport } from './reports.ts';
import { saveRun } from './routes/reports.ts';
import { notify } from './services.ts';
import { tenantToday } from './routes/rail.ts';
import { ALL_PERMISSIONS } from './rbac.ts';

/**
 * Фоновые задачи (ТЗ NOTIF-01, REPORT-01): идемпотентны (job_runs.run_key), ошибки пишутся в журнал,
 * пропущенный запуск догоняется без дубля. Вызываются по расписанию Vercel Cron (/api/cron/:job) или вручную.
 *  morning — сбор услуг за 3 дня, сверки на сегодня, очередь проблем, утренний отчёт за вчера (и догон за 3 дня);
 *  evening — очередь проблем и вечерний отчёт за сегодня.
 */
const addDays = (s: string, n: number) => { const x = new Date(`${s}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

export async function runJob(db: Db, job: 'morning' | 'evening') {
  // Тёплый экземпляр может жить несколько дней — держим демо в сегодняшнем дне и здесь.
  await refreshDemo(db).catch((e) => console.error('demo refresh failed', e));
  const tenants = await db.query<{ id: string }>(`SELECT id FROM tenants WHERE status='ACTIVE' AND NOT is_training`);
  const results: Record<string, unknown>[] = [];
  for (const t of tenants) {
    const today = await tenantToday(db, t.id);
    const runKey = `${job}:${t.id}:${today}`;
    const started = await db.one<{ id: string }>(
      `INSERT INTO job_runs (job, tenant_id, run_key, status) VALUES ($1,$2,$3,'RUNNING')
       ON CONFLICT (run_key) DO UPDATE SET status='RUNNING', started_at=now(), error=NULL WHERE job_runs.status='FAILED' RETURNING id`, [job, t.id, runKey]);
    if (!started) { results.push({ tenant: t.id, skipped: 'уже выполнено' }); continue; }
    try {
      const res = await db.tx(async (q) => {
        const out: Record<string, unknown> = {};
        const sites = (await q.query<{ id: string }>('SELECT id FROM sites WHERE tenant_id=$1', [t.id])).map((s) => s.id);
        const perms = new Set<string>(ALL_PERMISSIONS);
        if (job === 'morning') {
          out.services = await collectServices(q, t.id, addDays(today, -3), addDays(today, -1), null);
          out.reconciliations = (await runReconciliations(q, t.id, today, null)).length;
        }
        out.problems = await syncProblems(q, t.id);
        // Отчёт за день; утренний догоняет пропуски за 3 дня (dedupe — без дублей)
        const days = job === 'morning' ? [addDays(today, -3), addDays(today, -2), addDays(today, -1)] : [today];
        let made = 0;
        for (const on of days) {
          const r = await buildReport(q, t.id, sites, perms, job, { on });
          const id = await saveRun(q, t.id, job, r.params, r.data, 'SCHEDULED', null, `${job}:${on}`);
          if (id) {
            made++;
            for (const u of await managersOf(q, t.id)) {
              await notify(q, { tenantId: t.id, userId: u, kind: 'REPORT', title: `${r.data.title} за ${on.split('-').reverse().join('.')} готов`, link: `/reports?key=${job}&run=${id}`, dedupeKey: `report:${job}:${on}` });
            }
          }
        }
        out.reports = made;
        return out;
      });
      await db.query(`UPDATE job_runs SET status='DONE', result=$2, finished_at=now() WHERE id=$1`, [started.id, JSON.stringify(res)]);
      results.push({ tenant: t.id, ...res });
    } catch (e) {
      // Ошибка одного предприятия не останавливает остальные; следующий запуск повторит (FAILED → RUNNING)
      await db.query(`UPDATE job_runs SET status='FAILED', error=$2, finished_at=now() WHERE id=$1`, [started.id, String((e as Error).message ?? e).slice(0, 2000)]);
      results.push({ tenant: t.id, error: String((e as Error).message ?? e) });
    }
  }
  return results;
}
