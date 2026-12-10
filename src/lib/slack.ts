/**
 * The few Slack Web API calls Kurama makes, with the bot token from SLACK_BOT_TOKEN
 * (scopes chat:write, im:write, users:read). Plain fetch, no SDK.
 */

const API = 'https://slack.com/api';

export function slackConfigured(): boolean {
  return Boolean(process.env.SLACK_BOT_TOKEN);
}

async function call<T extends { ok: boolean; error?: string }>(
  method: string,
  init: { query?: Record<string, string>; body?: Record<string, unknown> },
): Promise<T> {
  const token = process.env.SLACK_BOT_TOKEN;
  if (!token) throw new Error('SLACK_BOT_TOKEN is not set');

  const url = new URL(`${API}/${method}`);
  for (const [k, v] of Object.entries(init.query ?? {})) url.searchParams.set(k, v);

  const res = await fetch(url, {
    method: init.body ? 'POST' : 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body ? { 'Content-Type': 'application/json; charset=utf-8' } : {}),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });

  if (!res.ok) throw new Error(`Slack ${method}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** The Slack user id for a work email, or null if they aren't in the workspace. */
export async function lookupUserByEmail(email: string): Promise<string | null> {
  const res = await call<{ ok: boolean; error?: string; user?: { id: string } }>('users.lookupByEmail', {
    query: { email },
  });
  if (res.ok) return res.user?.id ?? null;
  if (res.error === 'users_not_found') return null;
  throw new Error(`Slack users.lookupByEmail: ${res.error}`);
}

/**
 * Posts a message. `channel` is a user id (sends a DM from the bot) or a channel name or
 * id (the bot must be a member).
 */
export async function postMessage(channel: string, text: string): Promise<void> {
  const res = await call<{ ok: boolean; error?: string }>('chat.postMessage', {
    body: { channel, text, unfurl_links: false, unfurl_media: false },
  });
  if (!res.ok) throw new Error(`Slack chat.postMessage: ${res.error}`);
}
