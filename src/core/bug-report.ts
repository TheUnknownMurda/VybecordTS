/**
 * Posting a bug report to the maintainer's Discord webhook.
 *
 * The webhook can sit in a text channel or in a forum, and the two refuse each
 * other's request: a forum rejects a message that does not open a post of its
 * own (220001, "must have a thread_name or thread_id"), a text channel rejects
 * one that tries to (220003, "can only create threads in forum channels"). The
 * kind of channel cannot be asked beforehand — the webhook's own GET answers
 * the channel id, not its type — and it changes under a URL that does not:
 * Discord moves a webhook to another channel and keeps its id and token. So
 * the forum form goes first and a text channel's refusal sends the plain form.
 * The webhook can then move to a forum, where every report is a post of its
 * own that can be answered and closed, without a release having to follow it.
 *
 * Copies older than this send only the plain form, which a forum refuses:
 * moving the webhook stops their reports until they update.
 */

/** A forum refuses a webhook message that does not open a post. */
export const DISCORD_FORUM_NEEDS_THREAD = 220001;
/** A text channel refuses a webhook message that tries to open one. */
export const DISCORD_NOT_A_FORUM = 220003;
/** Discord's ceiling on a thread's name. */
export const THREAD_NAME_MAX = 100;

const POST_TIMEOUT_MS = 10_000;

/** The summary as a post title: one line, within Discord's limit. */
export function threadNameFor(summary: string): string {
  const line = summary.replace(/\s+/g, ' ').trim() || 'Bug report';
  return line.length > THREAD_NAME_MAX ? `${line.slice(0, THREAD_NAME_MAX - 1)}…` : line;
}

/**
 * Send one report. Resolves with the kind of channel that took it, throws with
 * Discord's status (and its error code, when it gave one) otherwise.
 *
 * At most two requests: the second only after a text channel's 220003, which
 * means the first one posted nothing.
 */
export async function postReport(
  webhookUrl: string,
  message: Record<string, unknown>,
  threadName: string,
  fetchImpl: typeof fetch = fetch,
): Promise<'forum' | 'channel'> {
  const send = (payload: Record<string, unknown>) => fetchImpl(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(POST_TIMEOUT_MS),
  });

  const asPost = await send({ ...message, thread_name: threadName });
  if (asPost.ok) return 'forum';
  const code = await discordCode(asPost);
  if (asPost.status !== 400 || code !== DISCORD_NOT_A_FORUM) throw webhookError(asPost.status, code);

  const plain = await send(message);
  if (plain.ok) return 'channel';
  throw webhookError(plain.status, await discordCode(plain));
}

/** Discord's numeric error code from a refusal's JSON body, if it has one. */
async function discordCode(resp: Response): Promise<number | null> {
  try {
    const body = await resp.json() as { code?: unknown };
    return typeof body.code === 'number' ? body.code : null;
  } catch {
    return null;
  }
}

/*
 * The code goes in the message because the status alone hides the cause that
 * matters most here: a forum set to require a tag refuses every webhook post
 * with 400 / 40067, which reads like a malformed report.
 */
function webhookError(status: number, code: number | null): Error {
  return new Error(code ? `Webhook returned ${status} (Discord code ${code})` : `Webhook returned ${status}`);
}
