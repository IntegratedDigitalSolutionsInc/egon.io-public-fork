// The deploy guard (scripts/pages-settings.ts): a deploy goes ahead only
// when the Pages project has the API's settings, non-empty.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchProject,
  missingSettings,
  parseEnv,
  type Project,
} from './pages-settings.ts';

const ACCESS = {
  ACCESS_AUD: { type: 'plain_text', value: 'aud' },
  ACCESS_TEAM_DOMAIN: {
    type: 'plain_text',
    value: 'https://example.cloudflareaccess.com',
  },
};
const PRODUCTION = {
  ...ACCESS,
  GITHUB_APP_ID: { type: 'plain_text', value: '123' },
  GITHUB_INSTALLATION_ID: { type: 'plain_text', value: '456' },
  DIAGRAMS_REPO: { type: 'plain_text', value: 'example-org/diagrams' },
  GITHUB_APP_PRIVATE_KEY: { type: 'secret_text', value: '' },
};
// Previews have their own App and repo, so they need the same settings.
const PREVIEW = {
  ...ACCESS,
  GITHUB_APP_ID: { type: 'plain_text', value: '789' },
  GITHUB_INSTALLATION_ID: { type: 'plain_text', value: '1011' },
  DIAGRAMS_REPO: { type: 'plain_text', value: 'example-org/diagrams-preview' },
  GITHUB_APP_PRIVATE_KEY: { type: 'secret_text', value: '' },
};

test('everything set: nothing missing', () => {
  const project: Project = {
    deployment_configs: {
      production: { env_vars: PRODUCTION },
      preview: { env_vars: PREVIEW },
    },
  };
  assert.deepEqual(missingSettings(project, 'production'), []);
  assert.deepEqual(missingSettings(project, 'preview'), []);
});

test('both environments need the GitHub settings and the key', () => {
  const project: Project = {
    deployment_configs: {
      production: { env_vars: ACCESS },
      preview: { env_vars: ACCESS },
    },
  };
  assert.deepEqual(missingSettings(project, 'production'), [
    'GITHUB_APP_ID',
    'GITHUB_INSTALLATION_ID',
    'DIAGRAMS_REPO',
    'GITHUB_APP_PRIVATE_KEY',
  ]);
  assert.deepEqual(missingSettings(project, 'preview'), [
    'GITHUB_APP_ID',
    'GITHUB_INSTALLATION_ID',
    'DIAGRAMS_REPO',
    'GITHUB_APP_PRIVATE_KEY',
  ]);
});

// What infra/main.tf holds until the App exists.
test('empty values count as missing', () => {
  const project: Project = {
    deployment_configs: {
      production: {
        env_vars: {
          ...PRODUCTION,
          GITHUB_APP_ID: { type: 'plain_text', value: '' },
          ACCESS_AUD: { type: 'plain_text', value: ' ' },
        },
      },
    },
  };
  assert.deepEqual(missingSettings(project, 'production'), [
    'ACCESS_AUD',
    'GITHUB_APP_ID',
  ]);
});

test('absent env_vars or configs count as missing', () => {
  assert.equal(
    missingSettings(
      { deployment_configs: { production: { env_vars: null } } },
      'production',
    ).length,
    6,
  );
  assert.equal(missingSettings({}, 'preview').length, 6);
});

test('a secret (whose value Cloudflare never returns) counts as set', () => {
  const project: Project = {
    deployment_configs: {
      preview: {
        env_vars: {
          ...PREVIEW,
          ACCESS_AUD: { type: 'secret_text', value: '' },
        },
      },
    },
  };
  assert.deepEqual(missingSettings(project, 'preview'), []);
});

test('only production or preview', () => {
  assert.equal(parseEnv('production'), 'production');
  assert.equal(parseEnv('preview'), 'preview');
  assert.throws(() => parseEnv(undefined));
  assert.throws(() => parseEnv('prod'));
});

test('an API error stops the deploy and never shows the token', async () => {
  const fake = (async () =>
    new Response(
      JSON.stringify({
        success: false,
        errors: [{ message: 'Authentication error' }],
      }),
      { status: 403 },
    )) as typeof fetch;
  await assert.rejects(fetchProject('secret-token', fake), (err: Error) => {
    assert.match(err.message, /403 Authentication error/);
    assert.ok(!err.message.includes('secret-token'));
    return true;
  });
});
