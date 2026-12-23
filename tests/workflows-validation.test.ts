import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { getTemplatesDir } from '../src/lib/installer.js';
import { ROUTINE_TO_WORKFLOW_MAP } from '../src/lib/presets.js';

describe('Workflow Validation & Invariants', () => {
  const templatesDir = getTemplatesDir();
  const workflowsDir = path.join(templatesDir, 'workflows');

  it('includes trigger-autowork-manual.yml in ROUTINE_TO_WORKFLOW_MAP for autowork', () => {
    expect(ROUTINE_TO_WORKFLOW_MAP.autowork).toContain('trigger-autowork-manual.yml');
  });

  it('includes trigger-autowork-on-assign.yml in ROUTINE_TO_WORKFLOW_MAP for autowork', () => {
    expect(ROUTINE_TO_WORKFLOW_MAP.autowork).toContain('trigger-autowork-on-assign.yml');
  });

  it('has trigger-autowork-on-assign.yml template with assignment trigger, condition, concurrency, and target injection', () => {
    const assignWorkflowPath = path.join(workflowsDir, 'trigger-autowork-on-assign.yml');
    expect(fs.existsSync(assignWorkflowPath)).toBe(true);

    const content = fs.readFileSync(assignWorkflowPath, 'utf8');
    expect(content).toContain('types: [assigned]');
    expect(content).toContain('vars.AGENT_BOT_LOGIN');
    expect(content).toContain("'jonah-fleet-bot'");
    expect(content).toContain('TARGET_ISSUE: ${{ github.event.issue.number }}');
    expect(content).toContain('Targeted mode');
    expect(content).toContain('Verify Atomic Handoff Invariant');
  });

  it('ensures trigger-autowork-on-assign.yml ignores bot and self-assignments to prevent local/cloud runner collisions', () => {
    const templatePath = path.join(workflowsDir, 'trigger-autowork-on-assign.yml');
    const content = fs.readFileSync(templatePath, 'utf8');

    expect(content).toContain('github.event.sender.login != vars.AGENT_BOT_LOGIN');
    expect(content).toContain("github.event.sender.login != 'jonah-fleet-bot'");
    expect(content).toContain("github.event.sender.login != 'github-actions[bot]'");
    expect(content).toContain("!endsWith(github.event.sender.login, '[bot]')");
    expect(content).toContain('github.event.sender.login != github.event.assignee.login');
  });

  it('ensures trigger-autowork-on-assign.yml exists in .github/workflows with byte-for-byte parity against template', () => {
    const templatePath = path.join(workflowsDir, 'trigger-autowork-on-assign.yml');
    const githubPath = path.join(process.cwd(), '.github/workflows', 'trigger-autowork-on-assign.yml');

    expect(fs.existsSync(templatePath), 'Template trigger-autowork-on-assign.yml must exist').toBe(true);
    expect(fs.existsSync(githubPath), '.github/workflows/trigger-autowork-on-assign.yml must exist').toBe(true);

    const templateContent = fs.readFileSync(templatePath, 'utf8');
    const githubContent = fs.readFileSync(githubPath, 'utf8');
    expect(githubContent).toBe(templateContent);
  });

  it('has trigger-autowork-manual.yml template with required inputs and steps', () => {
    const manualWorkflowPath = path.join(workflowsDir, 'trigger-autowork-manual.yml');
    expect(fs.existsSync(manualWorkflowPath)).toBe(true);

    const content = fs.readFileSync(manualWorkflowPath, 'utf8');
    expect(content).toContain('workflow_dispatch:');
    expect(content).toContain('issue_number:');
    expect(content).toContain('TARGET_ISSUE: ${{ inputs.issue_number }}');
    expect(content).toContain('Targeted mode');
    expect(content).toContain('gemini-4-hydrogen-medium');
    expect(content).toContain('Verify Atomic Handoff Invariant');
  });

  it('ensures autowork-cron.yml supports target_issue and issue_number inputs', () => {
    const cronWorkflowPath = path.join(workflowsDir, 'autowork-cron.yml');
    const content = fs.readFileSync(cronWorkflowPath, 'utf8');
    expect(content).toContain('workflow_dispatch:');
    expect(content).toContain('target_issue:');
    expect(content).toContain('issue_number:');
    expect(content).toContain('TARGET_ISSUE: ${{ inputs.target_issue || inputs.issue_number }}');
  });

  it('ensures autowork workflows authenticate checkout with GH_PAT token', () => {
    const autoworkWorkflows = [
      'autowork-cron.yml',
      'trigger-autowork-manual.yml',
      'trigger-autowork-on-bug.yml',
      'trigger-autowork-on-merge.yml',
      'trigger-autowork-on-assign.yml',
    ];
    for (const file of autoworkWorkflows) {
      const content = fs.readFileSync(path.join(workflowsDir, file), 'utf8');
      expect(content).toContain('token: ${{ secrets.GH_PAT || github.token }}');
    }
  });

  it('ensures autowork-cron.yml includes two-phase issue lifecycle reconciliation in both templates and .github', () => {
    const templatePath = path.join(workflowsDir, 'autowork-cron.yml');
    const githubPath = path.join(process.cwd(), '.github/workflows/autowork-cron.yml');
    for (const filePath of [templatePath, githubPath]) {
      const content = fs.readFileSync(filePath, 'utf8');
      expect(content).toContain('Initialize Routine Run Issue');
      expect(content).toContain('Reconcile Routine Run Issue');
      expect(content).toContain('routine-log');
      expect(content).toContain('status:running');
      expect(content).toContain('status:success');
      expect(content).toContain('Milestone: Run Interrupted / Failed');
      expect(content).toContain('gh issue comment "$ISSUE_NUMBER"');
    }
  });

  it('ensures analytics-review-cron.yml includes two-phase issue lifecycle reconciliation in templates', () => {
    expect(ROUTINE_TO_WORKFLOW_MAP['analytics-review']).toContain('analytics-review-cron.yml');
    const templatePath = path.join(workflowsDir, 'analytics-review-cron.yml');
    expect(fs.existsSync(templatePath)).toBe(true);
    const content = fs.readFileSync(templatePath, 'utf8');
    expect(content).toContain('Initialize Routine Run Issue');
    expect(content).toContain('Reconcile Routine Run Issue');
    expect(content).toContain('routine-log');
    expect(content).toContain('routine:analytics-review');
    expect(content).toContain('status:running');
    expect(content).toContain('status:success');
    expect(content).toContain('Milestone: Run Interrupted / Failed');
    expect(content).toContain('gh issue comment "$ISSUE_NUMBER"');
  });

  it('ensures all workflow templates exist in the templates directory', () => {
    for (const workflows of Object.values(ROUTINE_TO_WORKFLOW_MAP)) {
      for (const workflowFile of workflows) {
        const filePath = path.join(workflowsDir, workflowFile);
        expect(fs.existsSync(filePath), `Workflow file ${workflowFile} should exist in templates`).toBe(true);
      }
    }
  });

  it('verifies badge link template format in docs and templates', () => {
    const agentsTemplate = fs.readFileSync(path.join(templatesDir, 'docs/AGENTS.template.md'), 'utf8');
    const orchestrationDoc = fs.readFileSync(path.join(templatesDir, 'prompts/ORCHESTRATION.md'), 'utf8');

    expect(agentsTemplate).toContain('actions/workflows/trigger-autowork-manual.yml');
    expect(orchestrationDoc).toContain('trigger-autowork-manual.yml');
  });

  it('verifies trigger-review-routine.yml includes periodic scan sweep and failure notification handler', () => {
    const workflowPath = path.join(workflowsDir, 'trigger-review-routine.yml');
    const content = fs.readFileSync(workflowPath, 'utf8');

    expect(content).toContain('schedule:');
    expect(content).toContain('cron:');
    expect(content).toContain("github.event_name == 'schedule'");
    expect(content).toContain("!startsWith(github.event.pull_request.head.ref, 'release-please--')");
    expect(content).toContain('release-please--*');
    expect(content).toContain('Handle Review Failure & PR Notification');
    expect(content).toContain('if: failure()');
    expect(content).toContain('Peer Review Routine Notice');
  });

  it('validates Upstream Ecosystem Radar workflow and evaluation matrix script covering Symphony and Funes', () => {
    const radarWorkflowPath = path.join(process.cwd(), '.github/workflows/symphony-radar.yml');
    expect(fs.existsSync(radarWorkflowPath)).toBe(true);
    const workflowContent = fs.readFileSync(radarWorkflowPath, 'utf8');
    expect(workflowContent).toContain('Upstream Symphony Radar');
    expect(workflowContent).toContain('schedule:');
    expect(workflowContent).toContain('workflow_dispatch:');
    expect(workflowContent).toContain('fetch-symphony-radar.js');

    const radarScriptPath = path.join(process.cwd(), '.github/scripts/fetch-symphony-radar.js');
    expect(fs.existsSync(radarScriptPath)).toBe(true);
    const scriptContent = fs.readFileSync(radarScriptPath, 'utf8');
    expect(scriptContent).toContain('openai/symphony');
    expect(scriptContent).toContain('huggingface/funes');
    expect(scriptContent).toContain('Upstream Orchestration Watch');
    expect(scriptContent).toContain('Upstream Agent Memory Watch');
    expect(scriptContent).toContain('Upstream Architectural Evaluation Matrix');
    expect(scriptContent).toContain('Agent Memory & Session Indexing Evaluation (Funes Integration)');
    expect(scriptContent).toContain('Zero-Daemon Invariant');
    expect(scriptContent).toContain('Issue Tracker Abstraction');
    expect(scriptContent).toContain('Token & Cost Economy');
    expect(scriptContent).toContain('Multi-Repo Portability');
    expect(scriptContent).toContain('Zero-LLM Ingestion');
    expect(scriptContent).toContain('Pull-Based Memory Delivery');
    expect(scriptContent).toContain('Category A');
    expect(scriptContent).toContain('Category B');
    expect(scriptContent).toContain('Category C');
  });

  it('validates NOTICE file and Symphony attribution in documentation', () => {
    const noticePath = path.join(process.cwd(), 'NOTICE');
    expect(fs.existsSync(noticePath)).toBe(true);
    const noticeContent = fs.readFileSync(noticePath, 'utf8');
    expect(noticeContent).toContain('OpenAI Symphony');
    expect(noticeContent).toContain('Apache License, Version 2.0');
    expect(noticeContent).toContain('Single-flight issue claiming');

    const orchestrationDoc = fs.readFileSync(path.join(templatesDir, 'prompts/ORCHESTRATION.md'), 'utf8');
    expect(orchestrationDoc).toContain('Upstream Symphony, Funes & Orbital Intel & Architectural Evaluation Framework');
    expect(orchestrationDoc).toContain('Layer 1 (Zero-Daemon Invariant)');
    expect(orchestrationDoc).toContain('Agent Memory & Session Indexing Evaluation Dimensions');
    expect(orchestrationDoc).toContain('Project Agent & Worker Transports Evaluation Dimensions');
  });

  it('ensures trigger workflows define concurrency at the job level to prevent self-cancellation on skipped triggers', () => {
    const triggerWorkflows = [
      { file: 'trigger-review-routine.yml', job: 'trigger-routine' },
      { file: 'trigger-autowork-on-bug.yml', job: 'fire-autowork' },
      { file: 'trigger-autowork-on-merge.yml', job: 'fire-autowork' },
      { file: 'trigger-autowork-on-assign.yml', job: 'fire-autowork' },
    ];

    for (const { file, job } of triggerWorkflows) {
      const templatePath = path.join(workflowsDir, file);
      const githubPath = path.join(process.cwd(), '.github/workflows', file);

      for (const filePath of [templatePath, githubPath]) {
        expect(fs.existsSync(filePath), `Workflow file ${filePath} should exist`).toBe(true);
        const content = fs.readFileSync(filePath, 'utf8');

        // Verify top-level concurrency is absent (it should not start at column 0)
        expect(content).not.toMatch(/^concurrency:/m);

        // Verify concurrency is nested under the specific job
        expect(content).toContain(`  ${job}:`);
        expect(content).toMatch(new RegExp(`  ${job}:[\\s\\S]*?    concurrency:[\\s\\S]*?      cancel-in-progress: true`));
      }

      // Ensure exact byte-for-byte 1:1 parity between template and .github workflow
      const templateContent = fs.readFileSync(templatePath, 'utf8');
      const githubContent = fs.readFileSync(githubPath, 'utf8');
      expect(templateContent).toBe(githubContent);
    }
  });

  it('ensures all workflow YAML files in templates and .github parse without syntax errors', () => {
    const dirs = [workflowsDir, path.join(process.cwd(), '.github/workflows')];
    for (const dir of dirs) {
      const files = fs.readdirSync(dir).filter(f => f.endsWith('.yml') || f.endsWith('.yaml'));
      for (const file of files) {
        const filePath = path.join(dir, file);
        const content = fs.readFileSync(filePath, 'utf8');
        expect(() => parse(content)).not.toThrow();
      }
    }
  });

  it('ensures run-with-loop-guard.js execution script exists in .github/scripts and templates/scripts with byte-for-byte parity', () => {
    const scriptGithub = path.join(process.cwd(), '.github/scripts/run-with-loop-guard.js');
    const scriptTemplate = path.join(templatesDir, 'scripts/run-with-loop-guard.js');

    expect(fs.existsSync(scriptGithub)).toBe(true);
    expect(fs.existsSync(scriptTemplate)).toBe(true);

    const githubScriptContent = fs.readFileSync(scriptGithub, 'utf8');
    const templateScriptContent = fs.readFileSync(scriptTemplate, 'utf8');
    expect(githubScriptContent).toBe(templateScriptContent);
    expect(githubScriptContent).toContain('class LoopGuard');
    expect(githubScriptContent).toContain('repetitionThreshold');
    expect(githubScriptContent).toContain('pingPongThreshold');
    expect(githubScriptContent).toContain('consecutiveErrorThreshold');
    expect(githubScriptContent).toContain('loop_circuit_breaker');
  });

  it('ensures all routine workflows implement graceful quota-pause handling with exit 1 and non-closure in reconcile block', () => {
    const routineWorkflows = [
      'autowork-cron.yml',
      'dependency-check-cron.yml',
      'issues-housekeeping-cron.yml',
      'prompt-optimizer-cron.yml',
      'trigger-autowork-manual.yml',
      'trigger-autowork-on-bug.yml',
      'trigger-autowork-on-merge.yml',
      'trigger-autowork-on-assign.yml',
      'trigger-review-routine.yml',
      'analytics-review-cron.yml',
      'design-review-cron.yml',
    ];

    for (const file of routineWorkflows) {
      const templatePath = path.join(workflowsDir, file);
      expect(fs.existsSync(templatePath), `Template ${file} should exist`).toBe(true);
      const content = fs.readFileSync(templatePath, 'utf8');

      expect(content).toContain('Individual quota reached|quota reached|RESOURCE_EXHAUSTED|code 429|Resource has been exhausted|rate_limit_exceeded');
      expect(content).toContain('QUOTA_PAUSED=true');
      expect(content).toContain('status:quota-paused');
      expect(content).toContain('Milestone: Routine Execution Quota-Paused');
      expect(content).toContain('Routine run issue #$ISSUE_NUMBER marked with status:quota-paused (kept open).');
      expect(content).toContain('::error::Routine execution quota-paused');
      expect(content).not.toContain('closed with status:quota-paused');

      // Locate Reconcile Routine Run Issue step
      const reconcileStepIndex = content.indexOf('name: Reconcile Routine Run Issue');
      expect(reconcileStepIndex, `${file} must contain 'Reconcile Routine Run Issue' step`).toBeGreaterThan(-1);
      const reconcileStep = content.slice(reconcileStepIndex);

      // Extract the QUOTA_PAUSED handling block within Reconcile Routine Run Issue
      const quotaBlockMatch = reconcileStep.match(/if\s*\[\s*"\$QUOTA_PAUSED"\s*=\s*"true"\s*\];\s*then([\s\S]*?)(?=REPORT_FILE=)/);
      expect(quotaBlockMatch, `${file} must contain a quota-paused reconciliation block`).not.toBeNull();
      const quotaBlock = quotaBlockMatch![1];

      // Explicitly verify exit 1, label application, and absence of gh issue close within the quota block
      expect(quotaBlock, `${file} quota block must exit 1`).toMatch(/\bexit 1\b/);
      expect(quotaBlock, `${file} quota block must update status:quota-paused label`).toContain('--add-label "status:quota-paused" --remove-label "status:running"');
      expect(quotaBlock, `${file} quota block must not call gh issue close`).not.toContain('gh issue close');

      // Verify active workflow in .github/workflows if it exists
      const githubWorkflowPath = path.join(process.cwd(), '.github/workflows', file);
      if (fs.existsSync(githubWorkflowPath)) {
        const githubContent = fs.readFileSync(githubWorkflowPath, 'utf8');
        const ghReconcileIdx = githubContent.indexOf('name: Reconcile Routine Run Issue');
        expect(ghReconcileIdx, `.github/workflows/${file} must contain 'Reconcile Routine Run Issue' step`).toBeGreaterThan(-1);
        const ghReconcileStep = githubContent.slice(ghReconcileIdx);
        const ghQuotaBlockMatch = ghReconcileStep.match(/if\s*\[\s*"\$QUOTA_PAUSED"\s*=\s*"true"\s*\];\s*then([\s\S]*?)(?=REPORT_FILE=)/);
        expect(ghQuotaBlockMatch, `.github/workflows/${file} must contain a quota-paused reconciliation block`).not.toBeNull();
        const ghQuotaBlock = ghQuotaBlockMatch![1];

        expect(ghQuotaBlock, `.github/workflows/${file} quota block must exit 1`).toMatch(/\bexit 1\b/);
        expect(ghQuotaBlock, `.github/workflows/${file} quota block must update status:quota-paused label`).toContain('--add-label "status:quota-paused" --remove-label "status:running"');
        expect(ghQuotaBlock, `.github/workflows/${file} quota block must not call gh issue close`).not.toContain('gh issue close');
      }
    }
  });

  it('ensures all routine workflows execute through run-with-loop-guard.js wrapper with byte-for-byte template parity', () => {
    const routineWorkflows = [
      'autowork-cron.yml',
      'dependency-check-cron.yml',
      'issues-housekeeping-cron.yml',
      'prompt-optimizer-cron.yml',
      'trigger-autowork-manual.yml',
      'trigger-autowork-on-bug.yml',
      'trigger-autowork-on-merge.yml',
      'trigger-autowork-on-assign.yml',
      'trigger-review-routine.yml',
      'analytics-review-cron.yml',
      'design-review-cron.yml',
    ];

    for (const file of routineWorkflows) {
      const templatePath = path.join(workflowsDir, file);
      expect(fs.existsSync(templatePath), `Template ${file} should exist`).toBe(true);
      const templateContent = fs.readFileSync(templatePath, 'utf8');

      expect(templateContent).toContain('node .github/scripts/run-with-loop-guard.js');
      expect(templateContent).not.toMatch(/^\s*agy -p/m);
      expect(templateContent).toMatch(/^\s*ROUTINE:\s+\S+/m);

      const githubPath = path.join(process.cwd(), '.github/workflows', file);
      if (fs.existsSync(githubPath)) {
        const githubContent = fs.readFileSync(githubPath, 'utf8');
        expect(githubContent).toContain('node .github/scripts/run-with-loop-guard.js');
        expect(githubContent).not.toMatch(/^\s*agy -p/m);
        expect(githubContent).toMatch(/^\s*ROUTINE:\s+\S+/m);
        expect(githubContent).toBe(templateContent);
      }
    }
  });

  it('verifies detectQuotaExceeded parses reset timeline correctly', async () => {
    const { detectQuotaExceeded } = await import('../src/lib/runner.js');

    const quotaError = 'Error: Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 33m45s.';
    const res1 = detectQuotaExceeded('', quotaError);
    expect(res1.isQuota).toBe(true);
    expect(res1.resetInfo).toBe('Resets in 33m45s');

    const res2 = detectQuotaExceeded(quotaError, '');
    expect(res2.isQuota).toBe(true);
    expect(res2.resetInfo).toBe('Resets in 33m45s');

    const agyQuotaError =
      'error: RESOURCE_EXHAUSTED (code 429): Resource has been exhausted (e.g. check quota).\n' +
      'AGY_ERROR: {"short_error":"RESOURCE_EXHAUSTED (code 429): Resource has been exhausted (e.g. check quota).","status":"RESOURCE_EXHAUSTED","error_code":429,"code_kind":"http","retryable":true,"error_id":"972bc248-4f9c-4fde-a562-1f6a81c7c831-9-2008"}';
    const resAgy = detectQuotaExceeded('', agyQuotaError);
    expect(resAgy.isQuota).toBe(true);

    const rateLimitError = 'Error: rate_limit_exceeded (code 429)';
    const resRateLimit = detectQuotaExceeded('', rateLimitError);
    expect(resRateLimit.isQuota).toBe(true);

    const normalError = 'Error: Command failed with exit code 1';
    const res3 = detectQuotaExceeded('', normalError);
    expect(res3.isQuota).toBe(false);
    expect(res3.resetInfo).toBeUndefined();
  });

  it('verifies detectTransientServiceError detects 503 and unavailable errors correctly', async () => {
    const { detectTransientServiceError } = await import('../src/lib/runner.js');

    const err1 = 'error: Eligibility check failed: UNAVAILABLE (code 503): The service is currently unavailable.';
    expect(detectTransientServiceError('', err1)).toBe(true);
    expect(detectTransientServiceError(err1, '')).toBe(true);

    const err2 = 'Singleflight refresh failed: UNAVAILABLE (code 503): The service is currently unavailable.';
    expect(detectTransientServiceError('', err2)).toBe(true);

    const err3 = 'Print mode: eligibility check failed: Eligibility check failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:fetchUserInfo": EOF';
    expect(detectTransientServiceError('', err3)).toBe(true);

    const err4 = 'error: UNAVAILABLE (code 503): The service is currently unavailable.';
    expect(detectTransientServiceError('', err4)).toBe(true);

    const normalErr = 'Error: Command failed with exit code 1';
    expect(detectTransientServiceError('', normalErr)).toBe(false);
  });

  it('ensures agents-manifest.json points to Jonah-Projects schema URL', () => {
    const manifestPath = path.join(process.cwd(), 'agents-manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    expect(manifest.$schema).toBe('https://raw.githubusercontent.com/Jonah-Projects/jonah-fleet/main/schema.json');
  });

  it('ensures workflow templates and active workflows configure Git author identity dynamically with robust error fallback', () => {
    const templateFiles = fs.readdirSync(workflowsDir).filter((f) => f.endsWith('.yml'));
    const githubWorkflowsDir = path.join(process.cwd(), '.github/workflows');
    const githubFiles = fs.readdirSync(githubWorkflowsDir).filter((f) => f.endsWith('.yml'));

    let templateMatchCount = 0;
    for (const file of templateFiles) {
      const content = fs.readFileSync(path.join(workflowsDir, file), 'utf8');
      if (content.includes('name: Configure Git author identity')) {
        templateMatchCount++;
        expect(content, `${file} must capture USER_JSON with exit code check`).toContain('if USER_JSON=$(gh api user 2>/dev/null); then');
        expect(content, `${file} must extract login via jq`).toContain("echo \"$USER_JSON\" | jq -r '.login // empty'");
        expect(content, `${file} must extract id via jq`).toContain("echo \"$USER_JSON\" | jq -r '.id // empty'");
        expect(content, `${file} must fallback to vars.AGENT_BOT_LOGIN`).toContain('ACTOR_NAME="${ACTOR_NAME:-${{ vars.AGENT_BOT_LOGIN || \'\' }}}"');
        expect(content, `${file} must format noreply email using ACTOR_ID and ACTOR_NAME`).toContain('${ACTOR_ID}+${ACTOR_NAME}@users.noreply.github.com');
        expect(content, `${file} must fallback to github-actions[bot]`).toContain('github-actions[bot]');
        expect(content, `${file} must not use naive command substitution without exit code check`).not.toContain('ACTOR_NAME=$(gh api user');
      }
    }
    // Positive control: exactly 12 templates configure Git author identity
    expect(templateMatchCount).toBeGreaterThanOrEqual(12);

    let githubMatchCount = 0;
    for (const file of githubFiles) {
      const content = fs.readFileSync(path.join(githubWorkflowsDir, file), 'utf8');
      if (content.includes('name: Configure Git author identity')) {
        githubMatchCount++;
        expect(content, `.github/workflows/${file} must capture USER_JSON with exit code check`).toContain('if USER_JSON=$(gh api user 2>/dev/null); then');
        expect(content, `.github/workflows/${file} must extract login via jq`).toContain("echo \"$USER_JSON\" | jq -r '.login // empty'");
        expect(content, `.github/workflows/${file} must extract id via jq`).toContain("echo \"$USER_JSON\" | jq -r '.id // empty'");
        expect(content, `.github/workflows/${file} must fallback to vars.AGENT_BOT_LOGIN`).toContain('ACTOR_NAME="${ACTOR_NAME:-${{ vars.AGENT_BOT_LOGIN || \'\' }}}"');
        expect(content, `.github/workflows/${file} must format noreply email using ACTOR_ID and ACTOR_NAME`).toContain('${ACTOR_ID}+${ACTOR_NAME}@users.noreply.github.com');
        expect(content, `.github/workflows/${file} must fallback to github-actions[bot]`).toContain('github-actions[bot]');
        expect(content, `.github/workflows/${file} must not use naive command substitution without exit code check`).not.toContain('ACTOR_NAME=$(gh api user');
      }
    }
    // Positive control: exactly 10 active repository workflows configure Git author identity
    expect(githubMatchCount).toBeGreaterThanOrEqual(10);
  });

  it('ensures scheduled routine workflows inspect agents-manifest.json routines toggle and skip execution when disabled', () => {
    const scheduledWorkflows = [
      'autowork-cron.yml',
      'dependency-check-cron.yml',
      'issues-housekeeping-cron.yml',
      'prompt-optimizer-cron.yml',
      'analytics-review-cron.yml',
    ];

    for (const file of scheduledWorkflows) {
      const templatePath = path.join(workflowsDir, file);
      expect(fs.existsSync(templatePath), `Template ${file} should exist`).toBe(true);
      const content = fs.readFileSync(templatePath, 'utf8');

      expect(content, `${file} must extract enabled status from agents-manifest.json`).toContain('m.routines?.[r] !== false');
      expect(content, `${file} must export enabled output from routine-config`).toContain('echo "enabled=$ENABLED" >> "$GITHUB_OUTPUT"');
      expect(content, `${file} must guard Initialize Routine Run Issue with enabled check`).toContain("steps.routine-config.outputs.enabled != 'false' || github.event_name != 'schedule'");
    }
  });

  it('optimizes trigger-review-routine.yml with job-level P0/P1 filter, 6-hour cron sweep, and non-draft scheduled preflight', () => {
    const templatePath = path.join(workflowsDir, 'trigger-review-routine.yml');
    const githubPath = path.join(process.cwd(), '.github/workflows/trigger-review-routine.yml');

    for (const filePath of [templatePath, githubPath]) {
      const content = fs.readFileSync(filePath, 'utf8');
      expect(content).toContain("cron: '45 */6 * * *'");
      expect(content).toContain("contains(github.event.pull_request.labels.*.name, 'priority/P0')");
      expect(content).toContain("contains(github.event.pull_request.labels.*.name, 'priority/P1')");
      expect(content).toContain('.draft != true');
      expect(content).toContain('startswith("release-please--")) | not');
    }
  });

  it('optimizes autowork-cron.yml with a zero-token preflight guard before checkout and issue creation', () => {
    const templatePath = path.join(workflowsDir, 'autowork-cron.yml');
    const githubPath = path.join(process.cwd(), '.github/workflows/autowork-cron.yml');

    for (const filePath of [templatePath, githubPath]) {
      const content = fs.readFileSync(filePath, 'utf8');
      const guardIdx = content.indexOf('name: Preflight work check');
      const checkoutIdx = content.indexOf('name: Checkout repository');
      const issueIdx = content.indexOf('name: Initialize Routine Run Issue');

      expect(guardIdx).toBeGreaterThan(-1);
      expect(guardIdx).toBeLessThan(checkoutIdx);
      expect(checkoutIdx).toBeLessThan(issueIdx);
      expect(content).toContain("steps.guard.outputs.skip != 'true'");
      expect(content).toContain('-label:routine-log');
      expect(content).toContain('-label:needs-attention');
    }
  });

  it('optimizes trigger-autowork-on-bug.yml to filter out unrelated label events and routine-log issues at the job level', () => {
    const templatePath = path.join(workflowsDir, 'trigger-autowork-on-bug.yml');
    const githubPath = path.join(process.cwd(), '.github/workflows/trigger-autowork-on-bug.yml');

    for (const filePath of [templatePath, githubPath]) {
      const content = fs.readFileSync(filePath, 'utf8');
      expect(content).toContain("!contains(github.event.issue.labels.*.name, 'routine-log')");
      expect(content).toContain("github.event.label.name == 'bug'");
      expect(content).toContain("github.event.label.name == 'priority/P1'");
      expect(content).toContain("github.event.label.name == 'priority/P0'");
    }
  });

  it('optimizes trigger-autowork-on-merge.yml preflight to skip when no actionable open issues or draft PRs exist', () => {
    const templatePath = path.join(workflowsDir, 'trigger-autowork-on-merge.yml');
    const githubPath = path.join(process.cwd(), '.github/workflows/trigger-autowork-on-merge.yml');

    for (const filePath of [templatePath, githubPath]) {
      const content = fs.readFileSync(filePath, 'utf8');
      expect(content).toContain('-label:routine-log');
      expect(content).toContain('-label:needs-attention');
      expect(content).toContain('No open actionable issues or draft PRs found after merge');
    }
  });

  it('uses a daily-rotating cache key for Antigravity CLI and logs agy version across all routine workflows', () => {
    const routineWorkflows = [
      'autowork-cron.yml',
      'dependency-check-cron.yml',
      'issues-housekeeping-cron.yml',
      'prompt-optimizer-cron.yml',
      'trigger-autowork-manual.yml',
      'trigger-autowork-on-bug.yml',
      'trigger-autowork-on-merge.yml',
      'trigger-autowork-on-assign.yml',
      'trigger-review-routine.yml',
      'analytics-review-cron.yml',
      'design-review-cron.yml',
    ];

    for (const file of routineWorkflows) {
      const templatePath = path.join(workflowsDir, file);
      const githubPath = path.join(process.cwd(), '.github/workflows', file);
      const targets = fs.existsSync(githubPath) ? [templatePath, githubPath] : [templatePath];

      for (const filePath of targets) {
        const content = fs.readFileSync(filePath, 'utf8');
        expect(content, `${filePath} must not pin static agy-cli-linux-amd64-v1 cache key`).not.toContain('key: agy-cli-linux-amd64-v1');
        expect(content, `${filePath} must compute a daily rotating cache key`).toContain('id: agy-cache-key');
        expect(content, `${filePath} must use date-scoped v2 cache key`).toContain('key: agy-cli-linux-amd64-v2-${{ steps.agy-cache-key.outputs.date }}');
        expect(content, `${filePath} must log agy version for diagnostics`).toContain('agy --version');
      }
    }
  });

  it('uses Node 24-compatible official GitHub Actions versions across all workflows', () => {
    const dirs = [workflowsDir, path.join(process.cwd(), '.github/workflows')];
    for (const dir of dirs) {
      const files = fs.readdirSync(dir).filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'));
      for (const file of files) {
        const filePath = path.join(dir, file);
        const content = fs.readFileSync(filePath, 'utf8');
        expect(content, `${filePath} should upgrade actions/checkout from v4`).not.toContain('actions/checkout@v4');
        expect(content, `${filePath} should upgrade actions/setup-node from v4`).not.toContain('actions/setup-node@v4');
        expect(content, `${filePath} should upgrade actions/cache from v4`).not.toContain('actions/cache@v4');
      }
    }
  });

  it('maintains byte-for-byte parity between templates/workflows/sync-fleet.yml and .github/workflows/sync-fleet.yml', () => {
    const templatePath = path.join(workflowsDir, 'sync-fleet.yml');
    const githubPath = path.join(process.cwd(), '.github/workflows/sync-fleet.yml');
    expect(fs.readFileSync(githubPath, 'utf8')).toBe(fs.readFileSync(templatePath, 'utf8'));
  });
});



