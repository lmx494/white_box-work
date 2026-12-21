import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkflowEngine } from '../src/core/state-machine.js';
import type { DshCordisContext } from '../src/dsh/cordis-types.js';
import { apply } from '../src/dsh/plugin.js';

const tempDirs: string[] = [];

async function makeTempWorkspace(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'whitebox-planner-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true }))
  );
});

type PlannerAdapter = {
  buildPlan: (
    input: { goal?: string; runId?: string; workspaceRoot?: string },
    runtime?: Record<string, unknown>
  ) => Promise<unknown>;
};

function capturePlannerAdapter(): PlannerAdapter {
  let adapter: PlannerAdapter | null = null;
  const ctx = {
    get: () => undefined,
    on: () => () => undefined,
    inject: (names: string[], cb: (scoped: unknown) => void) => {
      if (!names.includes('workflowBus')) return;
      const scoped = {
        workflowBus: {
          register: (manifest: { slot?: string }, a: PlannerAdapter) => {
            if (manifest.slot === 'planner') adapter = a;
          },
          unregister: () => undefined,
        },
        effect: (fn: () => unknown) => {
          fn();
        },
      };
      cb(scoped);
    },
  } as unknown as DshCordisContext;
  apply(ctx, { workspaceRoot: os.tmpdir() });
  if (!adapter) throw new Error('planner adapter was not registered');
  return adapter;
}

describe('planner adapter: DSH steer receiver & blank session claim', () => {
  it('keeps agent as `this` when steering (regression: reading send of undefined)', async () => {
    const ws = await makeTempWorkspace();
    const engine = new WorkflowEngine(ws);
    await engine.initSession();

    // 模拟上次 /wsr 失败留下的残留：空白 CLARIFYING + 旧任务标记
    await fs.writeFile(
      path.join(ws, '.whitebox', '.pipeline-goal.json'),
      JSON.stringify({ goal: '旧任务', runId: 'wsr-old' }),
      'utf8'
    ).catch(() => undefined);

    const adapter = capturePlannerAdapter();
    const sent: unknown[] = [];
    const agent = {
      sent,
      send(msg: unknown) {
        sent.push(msg);
        return msg;
      },
      steer(msg: unknown) {
        this.send(msg);
        throw new Error('STEER_SENTINEL');
      },
    };

    await expect(
      adapter.buildPlan(
        { goal: '帮我把设备的运行状态管起来', runId: 'wsr-new', workspaceRoot: ws },
        { agent, createUserMessage: (i: Record<string, unknown>) => i }
      )
    ).rejects.toThrow(/STEER_SENTINEL/);
    expect(sent).toHaveLength(1);
  });
});
