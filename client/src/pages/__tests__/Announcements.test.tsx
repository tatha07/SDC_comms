// Announcements double-submit guard (M8): the Publish button is disabled while
// a post is in flight, but pressing Enter in a text input submits the form
// directly, bypassing the disabled button. The busy-guard (the sibling-form
// pattern, e.g. TaskCreate's `if (submitting) return;`) must ensure exactly
// one POST /api/announcements goes out per compose — a duplicate notifies the
// whole department twice and announcements have no delete UI to clean up.
import { describe, it, expect } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import Announcements from '../Announcements';
import { apiRoutes, leadUser, renderPage, stubFetch } from '../../test/harness';

/** Promise with an external resolve — keeps a stubbed POST "in flight". */
function pending() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => { resolve = res; });
  return { promise, resolve };
}

describe('Announcements — compose double-submit guard', () => {
  it('sends exactly one POST when the form is submitted again while the first is in flight', async () => {
    // The POST never settles until the test resolves it, so `posting` stays
    // true — the same window a real slow network leaves open.
    const gate = pending();
    const { calls } = stubFetch(apiRoutes(leadUser, {
      'GET /api/announcements': { announcements: [] },
      'POST /api/announcements': () => gate.promise,
    }));
    renderPage(<Announcements />, ['/announcements']);

    // lead of a department → the compose button is available
    fireEvent.click(await screen.findByRole('button', { name: 'New announcement' }));
    fireEvent.change(screen.getByPlaceholderText('What is this announcement about?'), { target: { value: 'Ship day moves' } });
    fireEvent.change(screen.getByPlaceholderText('Write the announcement…'), { target: { value: 'Ship day is now Friday.' } });
    const form = screen.getByPlaceholderText('What is this announcement about?').closest('form') as HTMLFormElement;
    expect(form).not.toBeNull();

    // first submit (Publish click or Enter) starts the POST…
    fireEvent.submit(form);
    // …then Enter in the title input fires the form's submit event again
    // while that POST is still in flight — the exact bypass of M8
    fireEvent.submit(form);

    const posts = calls.filter((c) => c.method === 'POST' && c.url === '/api/announcements');
    expect(posts).toHaveLength(1);

    // the guarded first submit still completes normally once the POST settles
    await act(async () => { gate.resolve(); });
    expect(await screen.findByText('Announcement published')).toBeInTheDocument();
  });
});
