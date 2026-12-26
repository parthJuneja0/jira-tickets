// Jira Cloud client. Uses REST API v2 because it returns and accepts
// descriptions/comments as text (wiki markup) rather than v3's nested JSON.

const LIST_FIELDS = 'summary,status,assignee,priority,issuetype,updated';
const SHOW_FIELDS = `${LIST_FIELDS},description,reporter,created,labels,attachment`;

export function assertKey(key) {
  if (!/^[A-Z][A-Z0-9_]*-\d+$/i.test(key ?? '')) {
    throw new Error(`"${key ?? ''}" is not a ticket key. Expected something like ABC-123.`);
  }
  return key.toUpperCase();
}

export class Jira {
  constructor({ baseUrl, email, token }) {
    const url = new URL(baseUrl);
    const local = ['localhost', '127.0.0.1'].includes(url.hostname);
    if (url.protocol !== 'https:' && !local) throw new Error('JIRA_BASE_URL must use https.');
    this.origin = url.origin;
    this.auth = `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`;
  }

  async request(method, path, { query, body } = {}) {
    const url = new URL(`/rest/api/2${path}`, this.origin);
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v !== undefined) url.searchParams.set(k, v);
    }
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: this.auth,
        Accept: 'application/json',
        ...(body && { 'Content-Type': 'application/json' }),
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    if (!res.ok) {
      let detail = '';
      try {
        const e = JSON.parse(text);
        detail = [...(e.errorMessages ?? []), ...Object.values(e.errors ?? {})].join(' ');
      } catch { /* non-JSON error page */ }
      const hint = {
        401: 'Check JIRA_EMAIL and JIRA_API_TOKEN in .env.',
        403: 'Your Jira account is not allowed to do this.',
        404: 'It does not exist, or your account cannot see it.',
      }[res.status] ?? '';
      throw Object.assign(new Error(`Jira returned ${res.status}. ${detail} ${hint}`.trim()), { status: res.status });
    }
    return text ? JSON.parse(text) : null;
  }

  // ---- Read ----
  me() { return this.request('GET', '/myself'); }

  async search(jql, limit = Infinity) {
    const issues = [];
    let nextPageToken;
    do {
      const page = await this.request('GET', '/search/jql', {
        query: { jql, fields: LIST_FIELDS, maxResults: Math.min(100, limit - issues.length), nextPageToken },
      });
      issues.push(...page.issues);
      nextPageToken = page.nextPageToken;
    } while (nextPageToken && issues.length < limit);
    return issues.slice(0, limit);
  }

  issue(key) {
    return this.request('GET', `/issue/${assertKey(key)}`, { query: { fields: SHOW_FIELDS } });
  }

  async comments(key) {
    const page = await this.request('GET', `/issue/${assertKey(key)}/comment`, {
      query: { orderBy: '-created', maxResults: 20 },
    });
    return { total: page.total, comments: page.comments.reverse() };
  }

  assignableUsers(key, query) {
    return this.request('GET', '/user/assignable/search', { query: { issueKey: assertKey(key), query } });
  }

  async download(attachment) {
    // Built from the id, not the URL in the response, so the token only goes to our Jira.
    const res = await fetch(new URL(`/rest/api/2/attachment/content/${Number(attachment.id)}`, this.origin), {
      headers: { Authorization: this.auth },
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`Could not download ${attachment.filename}: Jira returned ${res.status}.`);
    return Buffer.from(await res.arrayBuffer());
  }

  async transitions(key) {
    return (await this.request('GET', `/issue/${assertKey(key)}/transitions`)).transitions;
  }

  // ---- Write: only cli.js calls these, after confirmEdit() ----
  assign(key, accountId) {
    return this.request('PUT', `/issue/${assertKey(key)}/assignee`, { body: { accountId } });
  }

  setDescription(key, description) {
    return this.request('PUT', `/issue/${assertKey(key)}`, { body: { fields: { description } } });
  }

  addComment(key, body) {
    return this.request('POST', `/issue/${assertKey(key)}/comment`, { body: { body } });
  }

  transition(key, id) {
    return this.request('POST', `/issue/${assertKey(key)}/transitions`, { body: { transition: { id } } });
  }
}
