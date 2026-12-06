import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { promisify } from 'node:util';

const { execSyncMock, execFileMock } = vi.hoisted(() => ({
  execSyncMock: vi.fn(),
  execFileMock: vi.fn(),
}));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();

  const wrappedExecFile: any = (file: any, args: any, options: any, callback: any) => {
    if (execFileMock.getMockImplementation()) {
      return execFileMock(file, args, options, callback);
    }
    return actual.execFile(file, args, options, callback);
  };

  wrappedExecFile[promisify.custom] = (file: any, args: any, options: any) => {
    if (execFileMock.getMockImplementation()) {
      return new Promise((resolve, reject) => {
        execFileMock(file, args, options, (err: any, stdout: any, stderr: any) => {
          if (err) return reject(err);
          resolve({ stdout: stdout || '', stderr: stderr || '' });
        });
      });
    }
    const customPromisify = (actual.execFile as any)[promisify.custom];
    if (typeof customPromisify === 'function') {
      return customPromisify(file, args, options);
    }
    return promisify(actual.execFile)(file, args, options);
  };

  return {
    ...actual,
    execSync: (cmd: any, options?: any) => {
      if (execSyncMock.getMockImplementation()) {
        return execSyncMock(cmd, options);
      }
      return actual.execSync(cmd, options);
    },
    execFile: wrappedExecFile,
  };
});
import {
  discoverSkillsPrompt,
  buildRoutinePrompt,
  runLocalRoutine,
  LineBufferedStreamParser,
  parseStreamJsonEvent,
  formatVerboseEvent,
  buildAgyArgs,
  tryCreateLocalRunIssue,
  tryReconcileLocalRunIssue,
  tryReconcileLocalRunIssueAsync,
  tryMarkLocalRunInterruptedAsync,
  tryPostLocalRunMilestone,
  tryPostLocalRunMilestoneAsync,
  formatMilestoneCard,
  formatInterruptionCard,
  extractFreshRunReport,
  resolveExitCode,
  formatFallbackRunReport,
  detectPrematureRoutineExit,
  preserveUncommittedWork,
  detectTransientServiceError,
} from '../src/lib/runner.js';
import { recordDaemonSessionUsage, readDaemonState } from '../src/lib/daemon.js';

describe('Local Routine Runner', () => {
  let tmpRepo: string;

  beforeEach(() => {
    execSyncMock.mockReset();
    execFileMock.mockReset();
    tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'jonah-fleet-runner-test-'));
    fs.mkdirSync(path.join(tmpRepo, '.agents', 'skills', 'tdd'), { recursive: true });
    fs.writeFileSync(path.join(tmpRepo, '.agents', 'skills', 'tdd', 'SKILL.md'), '# TDD\n', 'utf8');

    fs.mkdirSync(path.join(tmpRepo, '.github', 'prompts'), { recursive: true });
    fs.writeFileSync(path.join(tmpRepo, '.github', 'prompts', 'autowork.md'), '# Autowork\n', 'utf8');
    fs.writeFileSync(path.join(tmpRepo, '.github', 'prompts', 'peer-review.md'), '# Peer Review\n', 'utf8');
    fs.writeFileSync(path.join(tmpRepo, '.github', 'prompts', 'optimizer.md'), '# Optimizer\n', 'utf8');
  });

  afterEach(() => {
    execSyncMock.mockReset();
    execFileMock.mockReset();
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  });

  it('discovers skills in .agents/skills directory', () => {
    const skills = discoverSkillsPrompt(tmpRepo);
    expect(skills).toContain('Read and follow .agents/skills/tdd/SKILL.md.');
  });

  it('scopes discovered skills by routine to prevent prompt context bloat', () => {
    fs.mkdirSync(path.join(tmpRepo, '.agents', 'skills', 'host-outreach'), { recursive: true });
    fs.writeFileSync(path.join(tmpRepo, '.agents', 'skills', 'host-outreach', 'SKILL.md'), '# Host Outreach\n', 'utf8');

    // peer-review routine should only get relevant skills (tdd, code-review, resolving-merge-conflicts), NOT host-outreach
    const peerReviewSkills = discoverSkillsPrompt(tmpRepo, 'peer-review');
    expect(peerReviewSkills).toContain('Read and follow .agents/skills/tdd/SKILL.md.');
    expect(peerReviewSkills).not.toContain('host-outreach');

    // Untyped / raw discovery should discover all skills
    const allSkills = discoverSkillsPrompt(tmpRepo);
    expect(allSkills).toContain('Read and follow .agents/skills/tdd/SKILL.md.');
    expect(allSkills).toContain('Read and follow .agents/skills/host-outreach/SKILL.md.');
  });

  it('builds autowork prompt in Targeted mode', () => {
    const prompt = buildRoutinePrompt(tmpRepo, 'autowork', { issue: 42 });
    expect(prompt).toContain('Targeted mode: work issue #42 directly');
    expect(prompt).toContain('Read and follow .agents/skills/tdd/SKILL.md.');
  });

  it('builds autowork prompt in Scan mode', () => {
    const prompt = buildRoutinePrompt(tmpRepo, 'autowork');
    expect(prompt).toContain('Scan mode: check open PRs for review comments to fix');
    expect(prompt).toContain('Read and follow .agents/skills/tdd/SKILL.md.');
  });

  it('builds peer-review prompt in Targeted mode', () => {
    const prompt = buildRoutinePrompt(tmpRepo, 'peer-review', { pr: 105 });
    expect(prompt).toContain('Targeted mode: review PR #105 directly');
  });

  it('builds peer-review prompt in Fast-Path Merge Mode when CI is cleared', () => {
    const prompt = buildRoutinePrompt(tmpRepo, 'peer-review', { pr: 105, fastPathMerge: true });
    expect(prompt).toContain('Fast-Path Merge Mode: PR #105 has already received clean code review approval');
    expect(prompt).toContain('gh pr merge 105 --squash --delete-branch');
    expect(prompt).not.toContain('Read and follow .agents/skills');
  });

  it('builds peer-review prompt in Scan mode', () => {
    const prompt = buildRoutinePrompt(tmpRepo, 'peer-review');
    expect(prompt).toContain('Scan mode: check open PRs and select the highest-priority PR');
  });

  it('builds peer-review prompt with routineIssueNumber', () => {
    const prompt = buildRoutinePrompt(tmpRepo, 'peer-review', { pr: 105, routineIssueNumber: 848 });
    expect(prompt).toContain('Targeted mode: review PR #105 directly.');
    expect(prompt).toContain('Tracking run log issue: #848.');
  });

  it('enforces headless execution guardrail in routine prompts', () => {
    const prompt = buildRoutinePrompt(tmpRepo, 'peer-review', { pr: 105 });
    expect(prompt).toContain('Execution Guardrail: You are executing in a headless autonomous session');
    expect(prompt).toContain('NEVER call schedule or yield your turn with plain text');
    expect(prompt).toContain("manage_task(Action='status')");
    expect(prompt).toContain("manage_subagents(Action='list')");
    expect(prompt).toContain('DO NOT busy-wait');
  });

  it('builds agy invocation args with stream-json output format', () => {
    const args = buildAgyArgs('Test prompt', 'gemini-4-hydrogen-high', '30m');
    expect(args).toContain('--output-format');
    const idx = args.indexOf('--output-format');
    expect(args[idx + 1]).toBe('stream-json');
    expect(args).toContain('--dangerously-skip-permissions');
  });

  it('runs local routine in dry-run mode without launching processes', async () => {
    const result = await runLocalRoutine({
      targetDir: tmpRepo,
      routine: 'autowork',
      issue: 99,
      dryRun: true,
      noWorktree: true,
    });

    expect(result.success).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain('[DRY RUN]');
    expect(result.output).toContain('issue #99');
  });

  it('accepts verbose flag in runLocalRoutine options', async () => {
    const result = await runLocalRoutine({
      targetDir: tmpRepo,
      routine: 'peer-review',
      pr: 10,
      dryRun: true,
      verbose: true,
      noWorktree: true,
    });

    expect(result.success).toBe(true);
    expect(result.output).toContain('[DRY RUN]');
  });

  it('accepts title option in runLocalRoutine and formats target label with title', async () => {
    const result = await runLocalRoutine({
      targetDir: tmpRepo,
      routine: 'peer-review',
      pr: 98,
      title: 'feat(runner): stream real-time granular activity (#96)',
      dryRun: true,
      noWorktree: true,
    });

    expect(result.success).toBe(true);
    expect(result.output).toContain('[DRY RUN]');
  });

  describe('detectTransientServiceError', () => {
    it('detects UNAVAILABLE 503 from stderr or output', () => {
      expect(
        detectTransientServiceError(
          '',
          'error: Eligibility check failed: UNAVAILABLE (code 503): The service is currently unavailable.'
        )
      ).toBe(true);
      expect(
        detectTransientServiceError(
          'Singleflight refresh failed: UNAVAILABLE (code 503): The service is currently unavailable.',
          ''
        )
      ).toBe(true);
    });

    it('detects handshake EOF and service unavailable patterns', () => {
      expect(
        detectTransientServiceError(
          '',
          'Print mode: eligibility check failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:fetchUserInfo": EOF'
        )
      ).toBe(true);
      expect(
        detectTransientServiceError(
          '',
          'HTTP status: 503 Service Unavailable'
        )
      ).toBe(true);
    });

    it('returns false for normal non-503 errors', () => {
      expect(detectTransientServiceError('Build error: exit code 1', '')).toBe(false);
      expect(detectTransientServiceError('', 'Error: git rebase failed')).toBe(false);
    });
  });

  describe('LineBufferedStreamParser', () => {
    it('buffers chunks across line splits correctly', () => {
      const lines: string[] = [];
      const parser = new LineBufferedStreamParser((line) => lines.push(line));

      parser.feed('{"event":"init"}\n{"event":"step_');
      expect(lines.length).toBe(1);
      expect(lines[0]).toBe('{"event":"init"}');

      parser.feed('update","step_update":{"state":"ACTIVE"}}\n');
      expect(lines.length).toBe(2);
      expect(lines[1]).toBe('{"event":"step_update","step_update":{"state":"ACTIVE"}}');
    });

    it('flushes trailing line without newline on flush()', () => {
      const lines: string[] = [];
      const parser = new LineBufferedStreamParser((line) => lines.push(line));

      parser.feed('trailing data');
      expect(lines.length).toBe(0);
      parser.flush();
      expect(lines.length).toBe(1);
      expect(lines[0]).toBe('trailing data');
    });
  });

  describe('parseStreamJsonEvent', () => {
    it('parses valid step_update tool events', () => {
      const raw = JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 2,
          state: 'ACTIVE',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: {
            name: 'run_command',
            parameters: { CommandLine: 'npx vitest run' },
          },
        },
      });

      const parsed = parseStreamJsonEvent(raw);
      expect(parsed).not.toBeNull();
      expect(parsed?.event).toBe('step_update');
      expect(parsed?.step_update?.tool_name).toBe('run_command');
      expect(parsed?.step_update?.tool_info?.parameters?.CommandLine).toBe('npx vitest run');
    });

    it('parses result events with response text and tokens', () => {
      const raw = JSON.stringify({
        event: 'result',
        result: {
          status: 'SUCCESS',
          response: '# Execution Summary\nDone.',
          duration_seconds: 12.5,
          usage: { total_tokens: 15400 },
        },
      });

      const parsed = parseStreamJsonEvent(raw);
      expect(parsed).not.toBeNull();
      expect(parsed?.event).toBe('result');
      expect(parsed?.result?.response).toContain('# Execution Summary');
      expect(parsed?.result?.usage?.total_tokens).toBe(15400);
    });

    it('parses step_update events with granular token usage breakdown', () => {
      const raw = JSON.stringify({
        event: 'step_update',
        step_update: {
          state: 'ACTIVE',
          step_type: 'agent_response',
          usage: {
            input_tokens: 12000,
            output_tokens: 800,
            thinking_tokens: 1100,
            total_tokens: 13900,
          },
        },
      });

      const parsed = parseStreamJsonEvent(raw);
      expect(parsed).not.toBeNull();
      expect(parsed?.step_update?.usage?.input_tokens).toBe(12000);
      expect(parsed?.step_update?.usage?.output_tokens).toBe(800);
      expect(parsed?.step_update?.usage?.thinking_tokens).toBe(1100);
      expect(parsed?.step_update?.usage?.total_tokens).toBe(13900);
    });

    it('returns null on invalid JSON', () => {
      expect(parseStreamJsonEvent('invalid json text')).toBeNull();
      expect(parseStreamJsonEvent('')).toBeNull();
    });
  });

  describe('recordDaemonSessionUsage', () => {
    it('accumulates sessionTokens on state and writes state to disk', () => {
      const state: any = { pid: 1234, sessionTokens: 5000 };
      recordDaemonSessionUsage(tmpRepo, state, { totalTokens: 12000 });
      expect(state.sessionTokens).toBe(17000);

      const persisted = readDaemonState(tmpRepo);
      expect(persisted?.sessionTokens).toBe(17000);
    });

    it('handles missing or undefined usage safely without modifying state', () => {
      const state: any = { pid: 1234, sessionTokens: 5000 };
      recordDaemonSessionUsage(tmpRepo, state, undefined);
      recordDaemonSessionUsage(tmpRepo, state, { totalTokens: undefined });
      expect(state.sessionTokens).toBe(5000);
    });
  });

  describe('formatVerboseEvent', () => {
    it('formats tool start and done events with human-friendly descriptions', () => {
      const toolStart = parseStreamJsonEvent(
        JSON.stringify({
          event: 'step_update',
          step_update: {
            state: 'ACTIVE',
            step_type: 'tool',
            tool_name: 'view_file',
            tool_info: { name: 'view_file', parameters: { AbsolutePath: '/path/to/runner.ts' } },
          },
        })
      )!;

      const formattedStart = formatVerboseEvent(toolStart);
      expect(formattedStart).toContain('[tool:start]');
      expect(formattedStart).toContain('view_file');
      expect(formattedStart).toContain('Reading runner.ts');

      const toolDone = parseStreamJsonEvent(
        JSON.stringify({
          event: 'step_update',
          step_update: {
            state: 'DONE',
            step_type: 'tool',
            tool_name: 'view_file',
            duration_seconds: 0.3,
          },
        })
      )!;

      const formattedDone = formatVerboseEvent(toolDone);
      expect(formattedDone).toContain('[tool:done]');
      expect(formattedDone).toContain('view_file');
      expect(formattedDone).toContain('0.3s');

      const toolError = parseStreamJsonEvent(
        JSON.stringify({
          event: 'step_update',
          step_update: {
            state: 'ERROR',
            step_type: 'tool',
            tool_name: 'view_file',
          },
        })
      )!;
      const formattedError = formatVerboseEvent(toolError);
      expect(formattedError).toContain('[tool:error]');
      expect(formattedError).toContain('view_file');

      const subagentDone = parseStreamJsonEvent(
        JSON.stringify({
          event: 'step_update',
          step_update: {
            state: 'DONE',
            step_type: 'subagent',
            tool_name: 'invoke_subagent',
            duration_seconds: 1.5,
          },
        })
      )!;
      const formattedSubagent = formatVerboseEvent(subagentDone);
      expect(formattedSubagent).toContain('[tool:done]');
      expect(formattedSubagent).toContain('invoke_subagent');
      expect(formattedSubagent).toContain('1.5s');
    });

    it('formats result event with token metrics', () => {
      const resultEvent = parseStreamJsonEvent(
        JSON.stringify({
          event: 'result',
          result: {
            status: 'SUCCESS',
            duration_seconds: 45.2,
            usage: { total_tokens: 28400 },
          },
        })
      )!;

      const formatted = formatVerboseEvent(resultEvent);
      expect(formatted).toContain('[result]');
      expect(formatted).toContain('SUCCESS');
      expect(formatted).toContain('45.2s');
      expect(formatted).toContain('28,400 tokens');
    });
  });

  describe('Routine Run Issue Lifecycle (runner:local)', () => {
    it('gracefully returns undefined when gh issue create fails or is offline', () => {
      // Pass a non-existent or invalid directory to trigger failure
      const result = tryCreateLocalRunIssue(
        '/dev/null/invalid-dir',
        'autowork',
        '2026-09-13T12-00-00Z',
        'autowork',
        'test-host'
      );
      expect(result).toBeUndefined();
    });

    it('creates local run issue with unbackticked target and preserves markdown in body file', () => {
      let executedCmd = '';
      let capturedBody = '';
      execSyncMock.mockImplementation((cmd: string) => {
        executedCmd = cmd;
        const match = cmd.match(/--body-file "([^"]+)"/);
        if (match && fs.existsSync(match[1])) {
          capturedBody = fs.readFileSync(match[1], 'utf8');
        }
        return 'https://github.com/Jonah-Projects/jonah-fleet/issues/4872';
      });

      const issueNum = tryCreateLocalRunIssue(
        '/tmp',
        'peer-review',
        '2026-10-02T14-25-21-699Z',
        'PR #4867',
        'test-host'
      );

      expect(issueNum).toBe(4872);
      expect(executedCmd).toContain('gh issue create');
      expect(executedCmd).toContain('--title "[peer-review] run 2026-10-02T14-25-21-699Z (PR #4867)"');
      expect(capturedBody).toContain('- **Target**: PR #4867');
      expect(capturedBody).not.toContain('- **Target**: `PR #4867`');
      expect(capturedBody).toContain('- **Routine**: `peer-review`');
    });

    it('gracefully handles errors in tryReconcileLocalRunIssue without throwing', () => {
      expect(() => {
        tryReconcileLocalRunIssue(
          '/dev/null/invalid-dir',
          9999,
          '# Report',
          0,
          'test-host'
        );
      }).not.toThrow();

      expect(() => {
        tryReconcileLocalRunIssue(
          '/dev/null/invalid-dir',
          9999,
          '# Report',
          1,
          'test-host',
          'autowork',
          { isQuota: true, resetInfo: 'Resets in 1h' }
        );
      }).not.toThrow();
    });

    it('gracefully handles errors in tryReconcileLocalRunIssueAsync without throwing', async () => {
      const result = await tryReconcileLocalRunIssueAsync(
        '/dev/null/invalid-dir',
        9999,
        '# Report',
        0,
        'test-host'
      );
      expect(result).toBe(false);

      const quotaResult = await tryReconcileLocalRunIssueAsync(
        '/dev/null/invalid-dir',
        9999,
        '# Report',
        1,
        'test-host',
        'autowork',
        { isQuota: true, resetInfo: 'Resets in 1h' }
      );
      expect(quotaResult).toBe(false);
    });

    it('reconciles quota-paused routine issue synchronously with formatted card and label updates without closing', () => {
      const executedCommands: string[] = [];
      const postedMilestones: string[] = [];
      const editedBodies: string[] = [];

      execSyncMock.mockImplementation((cmd: string) => {
        executedCommands.push(cmd);
        const milestoneMatch = cmd.match(/gh issue comment \d+ --body-file "([^"]+)"/);
        if (milestoneMatch && fs.existsSync(milestoneMatch[1])) {
          postedMilestones.push(fs.readFileSync(milestoneMatch[1], 'utf8'));
        }
        const editMatch = cmd.match(/gh issue edit \d+ --body-file "([^"]+)"/);
        if (editMatch && fs.existsSync(editMatch[1])) {
          editedBodies.push(fs.readFileSync(editMatch[1], 'utf8'));
        }
        return Buffer.from('');
      });

      tryReconcileLocalRunIssue(
        tmpRepo,
        100,
        '# Execution Report Body',
        1,
        'runner-box-1',
        'autowork',
        { isQuota: true, resetInfo: 'Resets in 45m' }
      );

      // Verify milestone card formatting
      expect(postedMilestones.length).toBe(1);
      expect(postedMilestones[0]).toContain('### ⏸️ Milestone: Routine Execution Quota-Paused');
      expect(postedMilestones[0]).toContain('- **Routine**: `autowork`');
      expect(postedMilestones[0]).toContain('- **Status**: LLM quota reached (`Resets in 45m`)');
      expect(postedMilestones[0]).toContain('- **Runner**: `local (runner-box-1)`');
      expect(postedMilestones[0]).toContain('- **Next Action**: Routine execution paused cleanly. Work will resume on next sweep after quota resets.');

      // Verify issue body update
      expect(editedBodies.length).toBe(1);
      expect(editedBodies[0]).toContain('# Execution Report Body');
      expect(editedBodies[0]).toContain('_Generated by Jonah Fleet local runner on runner-box-1._');

      // Verify label update command
      expect(executedCommands).toContain(
        'gh issue edit 100 --add-label "status:quota-paused" --remove-label "status:running"'
      );

      // Verify that issue close is NEVER called
      const closeCommand = executedCommands.find((c) => c.includes('gh issue close'));
      expect(closeCommand).toBeUndefined();
    });

    it('falls back to default resetInfo in synchronous quota card when resetInfo is omitted', () => {
      const postedMilestones: string[] = [];

      execSyncMock.mockImplementation((cmd: string) => {
        const milestoneMatch = cmd.match(/gh issue comment \d+ --body-file "([^"]+)"/);
        if (milestoneMatch && fs.existsSync(milestoneMatch[1])) {
          postedMilestones.push(fs.readFileSync(milestoneMatch[1], 'utf8'));
        }
        return Buffer.from('');
      });

      tryReconcileLocalRunIssue(
        tmpRepo,
        101,
        '# Report',
        1,
        'runner-box-2',
        'peer-review',
        { isQuota: true }
      );

      expect(postedMilestones.length).toBe(1);
      expect(postedMilestones[0]).toContain('- **Status**: LLM quota reached (`Resets in future window`)');
    });

    it('reconciles quota-paused routine issue asynchronously with formatted card and label updates without closing', async () => {
      const executedCommands: { file: string; args: string[] }[] = [];
      const postedMilestones: string[] = [];
      const editedBodies: string[] = [];

      execFileMock.mockImplementation((file: string, args: string[], options: any, callback: any) => {
        const cb = typeof options === 'function' ? options : callback;
        executedCommands.push({ file, args });

        if (file === 'gh' && args[0] === 'issue' && args[1] === 'comment') {
          const bodyFileIdx = args.indexOf('--body-file');
          if (bodyFileIdx !== -1 && fs.existsSync(args[bodyFileIdx + 1])) {
            postedMilestones.push(fs.readFileSync(args[bodyFileIdx + 1], 'utf8'));
          }
        }
        if (file === 'gh' && args[0] === 'issue' && args[1] === 'edit') {
          const bodyFileIdx = args.indexOf('--body-file');
          if (bodyFileIdx !== -1 && fs.existsSync(args[bodyFileIdx + 1])) {
            editedBodies.push(fs.readFileSync(args[bodyFileIdx + 1], 'utf8'));
          }
        }

        if (cb) cb(null, { stdout: '', stderr: '' });
      });

      const result = await tryReconcileLocalRunIssueAsync(
        tmpRepo,
        200,
        '# Async Execution Report',
        1,
        'async-host',
        'autowork',
        { isQuota: true, resetInfo: 'Resets in 2h' }
      );

      expect(result).toBe(true);

      // Verify milestone card formatting
      expect(postedMilestones.length).toBe(1);
      expect(postedMilestones[0]).toContain('### ⏸️ Milestone: Routine Execution Quota-Paused');
      expect(postedMilestones[0]).toContain('- **Routine**: `autowork`');
      expect(postedMilestones[0]).toContain('- **Status**: LLM quota reached (`Resets in 2h`)');
      expect(postedMilestones[0]).toContain('- **Runner**: `local (async-host)`');
      expect(postedMilestones[0]).toContain('- **Next Action**: Routine execution paused cleanly. Work will resume on next sweep after quota resets.');

      // Verify issue body update
      expect(editedBodies.length).toBe(1);
      expect(editedBodies[0]).toContain('# Async Execution Report');
      expect(editedBodies[0]).toContain('_Generated by Jonah Fleet local runner on async-host._');

      // Verify label edit command
      const labelCall = executedCommands.find(
        (c) =>
          c.file === 'gh' &&
          c.args[0] === 'issue' &&
          c.args[1] === 'edit' &&
          c.args.includes('--add-label') &&
          c.args.includes('status:quota-paused')
      );
      expect(labelCall).toBeDefined();
      expect(labelCall?.args).toEqual([
        'issue',
        'edit',
        '200',
        '--add-label',
        'status:quota-paused',
        '--remove-label',
        'status:running',
      ]);

      // Verify issue close is NEVER called
      const closeCall = executedCommands.find(
        (c) => c.file === 'gh' && c.args[0] === 'issue' && c.args[1] === 'close'
      );
      expect(closeCall).toBeUndefined();
    });

    it('falls back to default resetInfo in async quota card when resetInfo is omitted', async () => {
      const postedMilestones: string[] = [];

      execFileMock.mockImplementation((file: string, args: string[], options: any, callback: any) => {
        const cb = typeof options === 'function' ? options : callback;
        if (file === 'gh' && args[0] === 'issue' && args[1] === 'comment') {
          const bodyFileIdx = args.indexOf('--body-file');
          if (bodyFileIdx !== -1 && fs.existsSync(args[bodyFileIdx + 1])) {
            postedMilestones.push(fs.readFileSync(args[bodyFileIdx + 1], 'utf8'));
          }
        }
        if (cb) cb(null, { stdout: '', stderr: '' });
      });

      const result = await tryReconcileLocalRunIssueAsync(
        tmpRepo,
        201,
        '# Report',
        1,
        'async-host-2',
        'prompt-optimizer',
        { isQuota: true }
      );

      expect(result).toBe(true);
      expect(postedMilestones.length).toBe(1);
      expect(postedMilestones[0]).toContain('- **Status**: LLM quota reached (`Resets in future window`)');
    });

    it('gracefully handles errors in tryMarkLocalRunInterruptedAsync without throwing', async () => {
      const result = await tryMarkLocalRunInterruptedAsync(
        '/dev/null/invalid-dir',
        9999,
        'test-host'
      );
      expect(result).toBe(false);
    });

    it('gracefully handles errors in tryPostLocalRunMilestoneAsync without throwing', async () => {
      const result = await tryPostLocalRunMilestoneAsync(
        '/dev/null/invalid-dir',
        9999,
        'card'
      );
      expect(result).toBe(false);
    });

    it('formats a compact milestone card conforming to the 5-point schema', () => {
      const card = formatMilestoneCard({
        emoji: '🧭',
        milestoneTitle: 'Intake & Strategy',
        phase: 'Phase 1 · Target Selection & Planning',
        status: '⏳ In Progress',
        targetOrContext: '#124 (Fix token refresh in auth client)',
        keyDecisionOrFinding: 'Identified race condition in token-store.ts. Adding failing regression test first.',
        next: 'Implementation & Test Verification',
      });

      expect(card).toContain('### 🧭 Milestone: Intake & Strategy');
      expect(card).toContain('- **Phase**: `Phase 1 · Target Selection & Planning`');
      expect(card).toContain('- **Status**: ⏳ In Progress');
      expect(card).toContain('- **Target / Context**: #124 (Fix token refresh in auth client)');
      expect(card).not.toContain('- **Target / Context**: `#124');
      expect(card).toContain('- **Key Decision / Finding**: Identified race condition in token-store.ts. Adding failing regression test first.');
      expect(card).toContain('- **Next**: Implementation & Test Verification');
    });

    it('formats an interruption card for failed/interrupted runs', () => {
      const card = formatInterruptionCard({
        routine: 'autowork',
        status: 'failure',
        step: 'Run Autowork agy step',
        logUrl: 'https://github.com/org/repo/actions/runs/12345',
      });

      expect(card).toContain('### ❌ Milestone: Run Interrupted / Failed');
      expect(card).toContain('- **Routine**: `autowork`');
      expect(card).toContain('- **Status**: Routine execution interrupted or failed (`failure`)');
      expect(card).toContain('- **Step**: Run Autowork agy step');
      expect(card).toContain('- **Action Log**: [View Run Logs](https://github.com/org/repo/actions/runs/12345)');
    });

    it('gracefully handles errors in tryPostLocalRunMilestone without throwing', () => {
      expect(() => {
        tryPostLocalRunMilestone(
          '/dev/null/invalid-dir',
          9999,
          '### 🧭 Milestone: Test'
        );
      }).not.toThrow();
    });
  });

  describe('extractFreshRunReport & Stale Report Guardrails', () => {
    it('reads fresh execution report when created during routine', () => {
      const execDir = path.join(tmpRepo, 'exec');
      const targetDir = path.join(tmpRepo, 'target');
      fs.mkdirSync(path.join(execDir, '.jonah-fleet'), { recursive: true });
      fs.mkdirSync(path.join(targetDir, '.jonah-fleet'), { recursive: true });

      const execReport = path.join(execDir, '.jonah-fleet', 'run-report.md');
      const targetReport = path.join(targetDir, '.jonah-fleet', 'run-report.md');
      fs.writeFileSync(execReport, '# Fresh Execution Report', 'utf8');

      const startTime = Date.now() - 5000;
      const report = extractFreshRunReport(execReport, targetReport, startTime);
      expect(report).toBe('# Fresh Execution Report');
    });

    it('reads fresh target report when execution report does not exist', () => {
      const execDir = path.join(tmpRepo, 'exec');
      const targetDir = path.join(tmpRepo, 'target');
      fs.mkdirSync(path.join(targetDir, '.jonah-fleet'), { recursive: true });

      const execReport = path.join(execDir, '.jonah-fleet', 'run-report.md');
      const targetReport = path.join(targetDir, '.jonah-fleet', 'run-report.md');
      fs.writeFileSync(targetReport, '# Fresh Target Report', 'utf8');

      const startTime = Date.now() - 5000;
      const report = extractFreshRunReport(execReport, targetReport, startTime);
      expect(report).toBe('# Fresh Target Report');
    });

    it('ignores stale report modified prior to routine startTime', () => {
      const execDir = path.join(tmpRepo, 'exec');
      const targetDir = path.join(tmpRepo, 'target');
      fs.mkdirSync(path.join(targetDir, '.jonah-fleet'), { recursive: true });

      const execReport = path.join(execDir, '.jonah-fleet', 'run-report.md');
      const targetReport = path.join(targetDir, '.jonah-fleet', 'run-report.md');
      fs.writeFileSync(targetReport, '# Stale Report From Yesterday', 'utf8');

      // Backdate the file mtime by 1 hour
      const pastTime = new Date(Date.now() - 3600 * 1000);
      fs.utimesSync(targetReport, pastTime, pastTime);

      const startTime = Date.now() - 5000;
      const report = extractFreshRunReport(execReport, targetReport, startTime);
      expect(report).toBeNull();
    });

    it('returns null when neither execution nor target report exists', () => {
      const execReport = path.join(tmpRepo, 'non-existent-exec', '.jonah-fleet', 'run-report.md');
      const targetReport = path.join(tmpRepo, 'non-existent-target', '.jonah-fleet', 'run-report.md');

      const report = extractFreshRunReport(execReport, targetReport, Date.now() - 5000);
      expect(report).toBeNull();
    });
  });

  describe('resolveExitCode', () => {
    it('returns code when code is non-null and no signal', () => {
      expect(resolveExitCode(0, null)).toBe(0);
      expect(resolveExitCode(1, null)).toBe(1);
      expect(resolveExitCode(127, null)).toBe(127);
    });

    it('returns non-zero exit code (1) when code is null and process was killed by a signal', () => {
      expect(resolveExitCode(null, 'SIGTERM')).toBe(1);
      expect(resolveExitCode(null, 'SIGINT')).toBe(1);
      expect(resolveExitCode(null, 'SIGKILL')).toBe(1);
    });

    it('returns 0 when code is null and signal is null or undefined', () => {
      expect(resolveExitCode(null, null)).toBe(0);
      expect(resolveExitCode(null, undefined as any)).toBe(0);
    });

    it('preserves numeric exit code even if signal is present', () => {
      expect(resolveExitCode(130, 'SIGINT')).toBe(130);
    });
  });

  describe('formatFallbackRunReport & Stderr Diagnostics', () => {
    it('formats a successful run summary table without error output block when exitCode is 0', () => {
      const report = formatFallbackRunReport({
        routine: 'autowork',
        timestamp: '2026-09-16T12-00-00Z',
        exitCode: 0,
        hostname: 'test-runner',
        targetLabel: 'Issue #171',
        durationSec: 42,
        output: 'Completed successfully',
        stderr: '',
      });

      expect(report).toContain('## Run Summary');
      expect(report).toContain('| Result | `SUCCESS` |');
      expect(report).toContain('| Exit Code | `0` |');
      expect(report).toContain('| Host | `test-runner` |');
      expect(report).toContain('| Target | `Issue #171` |');
      expect(report).toContain('| Duration | `42s` |');
      expect(report).not.toContain('### Error Output');
    });

    it('includes stderr in Error Output when exitCode is non-zero even if stdout is empty', () => {
      const report = formatFallbackRunReport({
        routine: 'autowork',
        timestamp: '2026-09-16T12-00-00Z',
        exitCode: 1,
        hostname: 'test-runner',
        targetLabel: 'Issue #171',
        durationSec: 10,
        output: '',
        stderr: 'Error: Cannot find module agy\n    at Function.execute (cli.js:12:3)',
      });

      expect(report).toContain('| Result | `FAILURE` |');
      expect(report).toContain('| Exit Code | `1` |');
      expect(report).toContain('### Error Output');
      expect(report).toContain('Error: Cannot find module agy');
      expect(report).toContain('at Function.execute (cli.js:12:3)');
    });

    it('combines stdout and stderr and trims to trailing 15 lines', () => {
      const stdoutLines = Array.from({ length: 10 }, (_, i) => `stdout line ${i + 1}`).join('\n');
      const stderrLines = Array.from({ length: 10 }, (_, i) => `stderr line ${i + 1}`).join('\n');

      const report = formatFallbackRunReport({
        routine: 'peer-review',
        timestamp: '2026-09-16T12-00-00Z',
        exitCode: 1,
        hostname: 'test-runner',
        targetLabel: 'PR #100',
        durationSec: 15,
        output: stdoutLines,
        stderr: stderrLines,
      });

      expect(report).toContain('### Error Output');
      // Total 20 lines, should only contain the trailing 15 lines
      expect(report).not.toContain('stdout line 1\n');
      expect(report).not.toContain('stdout line 5\n');
      expect(report).toContain('stdout line 6');
      expect(report).toContain('stderr line 10');
    });

    it('strips ANSI color escape sequences from error output', () => {
      const report = formatFallbackRunReport({
        routine: 'autowork',
        timestamp: '2026-09-16T12-00-00Z',
        exitCode: 1,
        hostname: 'test-runner',
        targetLabel: 'Issue #171',
        durationSec: 5,
        output: '',
        stderr: '\u001b[31mFatal error:\u001b[39m \u001b[1mProcess crashed\u001b[22m',
      });

      expect(report).toContain('### Error Output');
      expect(report).toContain('Fatal error: Process crashed');
      expect(report).not.toContain('\u001b[31m');
    });

    it('omits Error Output block when exitCode is non-zero but output and stderr are empty', () => {
      const report = formatFallbackRunReport({
        routine: 'autowork',
        timestamp: '2026-09-16T12-00-00Z',
        exitCode: 1,
        hostname: 'test-runner',
        targetLabel: 'Issue #171',
        durationSec: 5,
        output: '   ',
        stderr: '',
      });

      expect(report).toContain('| Result | `FAILURE` |');
      expect(report).toContain('| Exit Code | `1` |');
      expect(report).not.toContain('### Error Output');
    });

    it('includes Decision row when peer-review succeeds and outcome is detected from output', () => {
      const reportMerged = formatFallbackRunReport({
        routine: 'peer-review',
        timestamp: '2026-10-02T07-21-17Z',
        exitCode: 0,
        hostname: 'penguin',
        targetLabel: 'PR #4815 (eliminate duplicate...)',
        durationSec: 416,
        output: 'Ran gh pr merge 4815 --squash --delete-branch. Squash-merged PR #4815.',
      });
      expect(reportMerged).toContain('| Decision | `MERGE` |');

      const reportBounced = formatFallbackRunReport({
        routine: 'peer-review',
        timestamp: '2026-10-02T07-21-17Z',
        exitCode: 0,
        hostname: 'penguin',
        targetLabel: 'PR #4815 (eliminate duplicate...)',
        durationSec: 416,
        output: 'Ran gh pr ready 4815 --undo. Bounced PR #4815 back to draft.',
      });
      expect(reportBounced).toContain('| Decision | `BOUNCE` |');
    });

    it('includes token usage breakdown and limit percentages when usage is provided', () => {
      const report = formatFallbackRunReport({
        routine: 'peer-review',
        timestamp: '2026-10-03T08-30-00Z',
        exitCode: 0,
        hostname: 'penguin',
        targetLabel: 'PR #601',
        durationSec: 42,
        usage: {
          totalTokens: 14250,
          inputTokens: 11800,
          outputTokens: 950,
          thinkingTokens: 1500,
        },
      });

      expect(report).toContain('| Run Tokens | `14,250` (`11,800 in · 950 out · 1,500 think`) |');
      expect(report).toContain('| Run % of Limits | `0.71%` of 5h (`2.0M`) · `0.16%` of weekly (`8.75M`) |');
    });

    it('includes rolling window usage lines with independent window statuses when repoRoot is provided', () => {
      const runsDir = path.join(tmpRepo, '.jonah-fleet', 'runs');
      fs.mkdirSync(runsDir, { recursive: true });

      const now = Date.now();
      // 5h run: 60k tokens
      fs.writeFileSync(
        path.join(runsDir, 'recent-run.json'),
        JSON.stringify({
          routine: 'autowork',
          timestamp: new Date(now - 1 * 3600 * 1000).toISOString(),
          usage: { totalTokens: 60_000 },
        })
      );
      // Older run (outside 5h, within 7d): 9.5M tokens (> 8.75M -> EXCEEDED)
      fs.writeFileSync(
        path.join(runsDir, 'older-run.json'),
        JSON.stringify({
          routine: 'autowork',
          timestamp: new Date(now - 24 * 3600 * 1000).toISOString(),
          usage: { totalTokens: 9_500_000 },
        })
      );

      const report = formatFallbackRunReport({
        routine: 'autowork',
        timestamp: '2026-10-03T08-30-00Z',
        exitCode: 0,
        hostname: 'penguin',
        targetLabel: 'Issue #42',
        durationSec: 30,
        usage: { totalTokens: 60_000 },
        repoRoot: tmpRepo,
      });

      expect(report).toContain('| 5h Window Usage | `60,000 / 2,000,000` tokens (`3.0%` · `[HEALTHY]`) |');
      expect(report).toContain('| Weekly Spend | `9,560,000 / 8,750,000` tokens (`109.3%` · `[EXCEEDED]`) |');
    });

    it('renders real plan quota row in fallback report when planQuota is provided', () => {
      const report = formatFallbackRunReport({
        routine: 'peer-review',
        timestamp: '2026-10-03T09-00-00Z',
        exitCode: 0,
        hostname: 'penguin',
        targetLabel: 'PR #101',
        durationSec: 25,
        usage: { totalTokens: 12_000 },
        planQuota: {
          available: true,
          groups: {},
          gemini5hRemainingPct: 43.0,
          geminiWeeklyRemainingPct: 16.2,
          fetchedAt: new Date().toISOString(),
        },
        repoRoot: tmpRepo,
      });

      expect(report).toContain('| Real Plan Quota | Gemini 5h: `43.0% remaining` · Weekly: `16.2% remaining` |');
    });

    it('renders Gemini and Claude/GPT plan quota in fallback run report when both are present', () => {
      const report = formatFallbackRunReport({
        routine: 'peer-review',
        timestamp: '2026-10-03T09-00-00Z',
        exitCode: 0,
        hostname: 'penguin',
        targetLabel: 'PR #101',
        durationSec: 25,
        usage: { totalTokens: 12_000 },
        planQuota: {
          available: true,
          groups: {},
          gemini5hRemainingPct: 43.0,
          geminiWeeklyRemainingPct: 16.2,
          claude5hRemainingPct: 100.0,
          claudeWeeklyRemainingPct: 100.0,
          fetchedAt: new Date().toISOString(),
        },
        repoRoot: tmpRepo,
      });

      expect(report).toContain('| Real Plan Quota | Gemini 5h: `43.0% remaining` · Weekly: `16.2% remaining`<br>Claude/GPT 5h: `100.0% remaining` · Weekly: `100.0% remaining` |');
    });

    it('renders real plan quota in fallback report when usage or totalTokens is undefined', () => {
      const report = formatFallbackRunReport({
        routine: 'autowork',
        timestamp: '2026-10-03T09-00-00Z',
        exitCode: 1,
        hostname: 'penguin',
        targetLabel: 'Issue #42',
        durationSec: 10,
        planQuota: {
          available: true,
          groups: {},
          gemini5hRemainingPct: 43.0,
          geminiWeeklyRemainingPct: 16.2,
          fetchedAt: new Date().toISOString(),
        },
      });

      expect(report).toContain('| Real Plan Quota | Gemini 5h: `43.0% remaining` · Weekly: `16.2% remaining` |');
    });
  });

  describe('detectPrematureRoutineExit', () => {
    it('detects premature turn yield when agent output indicates verification in progress', () => {
      const output = 'Verification is in progress. Once TypeScript checks finish, the test suite and subagent review passes will execute.';
      const result = detectPrematureRoutineExit(output, 'peer-review');
      expect(result).toContain('Premature session termination');
      expect(result).toContain('Agent yielded turn on background task');
    });

    it('detects premature turn yield when agent output indicates waiting for test run to finish', () => {
      const output = 'I have started running the test suite on the base repository.\nWaiting for test run to finish.';
      const result = detectPrematureRoutineExit(output, 'peer-review');
      expect(result).toContain('Premature session termination');
    });

    it('detects premature exit when peer-review claimed a PR but took no terminal action', () => {
      const output = 'Starting review (round 1) · Run Log #4292\nInspected diff and files.';
      const result = detectPrematureRoutineExit(output, 'peer-review');
      expect(result).toContain('Premature peer-review termination');
      expect(result).toContain('without executing terminal action');
    });

    it('returns null when peer-review executed a squash-merge', () => {
      const output = 'Starting review (round 1)\nRan verification checks.\nSquash-merged PR #105 into main.';
      const result = detectPrematureRoutineExit(output, 'peer-review');
      expect(result).toBeNull();
    });

    it('returns null when peer-review converted PR back to draft with findings', () => {
      const output = 'Starting review (round 1)\nFound blocking security flaw.\ngh pr ready 105 --undo\nConverted PR #105 back to draft.';
      const result = detectPrematureRoutineExit(output, 'peer-review');
      expect(result).toBeNull();
    });

    it('returns null when peer-review completed with milestone card', () => {
      const output = 'Starting review (round 1)\n### 🏁 Milestone: Run Completed\n- **Status**: ✅ SUCCESS\n- **Key Decision / Finding**: Review completed with decision `MERGE`.';
      const result = detectPrematureRoutineExit(output, 'peer-review');
      expect(result).toBeNull();
    });

    it('returns null when output is empty or routine has no premature patterns', () => {
      expect(detectPrematureRoutineExit('', 'peer-review')).toBeNull();
      expect(detectPrematureRoutineExit('Clean autowork run completed.', 'autowork')).toBeNull();
    });
  });

  describe('preserveUncommittedWork', () => {
    it('returns preserved false when worktreePath does not exist', async () => {
      const result = await preserveUncommittedWork('/non/existent/path', 'autowork');
      expect(result.preserved).toBe(false);
    });

    it('returns preserved false when git status is clean', async () => {
      // Initialize a real git repo in tmpRepo with all files committed
      const { execSync } = await import('node:child_process');
      execSync('git init && git config user.email "test@fleet.local" && git config user.name "Fleet Test" && git add -A && git commit -m "initial"', {
        cwd: tmpRepo,
        stdio: 'ignore',
      });
      const result = await preserveUncommittedWork(tmpRepo, 'autowork');
      expect(result.preserved).toBe(false);
    });

    it('commits uncommitted files and returns preserved true with commitSha and fileCount', async () => {
      const { execSync } = await import('node:child_process');
      execSync('git init && git config user.email "test@fleet.local" && git config user.name "Fleet Test" && git add -A && git commit -m "initial"', {
        cwd: tmpRepo,
        stdio: 'ignore',
      });

      // Create some uncommitted changes
      fs.writeFileSync(path.join(tmpRepo, 'modified.txt'), 'hello world', 'utf8');
      fs.writeFileSync(path.join(tmpRepo, 'new-file.ts'), 'export const x = 1;', 'utf8');

      const result = await preserveUncommittedWork(tmpRepo, 'autowork');
      expect(result.preserved).toBe(true);
      expect(result.fileCount).toBe(2);
      expect(result.commitSha).toBeDefined();

      // Verify git log contains wip commit
      const log = execSync('git log -n 1 --pretty=%B', { cwd: tmpRepo, encoding: 'utf8' });
      expect(log).toContain('wip(autowork): preserve uncommitted work');

      // Verify working tree is now clean
      const status = execSync('git status --porcelain', { cwd: tmpRepo, encoding: 'utf8' });
      expect(status.trim()).toBe('');
    });
  });
});

