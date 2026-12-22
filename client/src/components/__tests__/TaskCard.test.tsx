// TaskCard structural contract: the whole card is one link to the task detail,
// and any action (Delete) is a SIBLING element outside that link — never a
// clickable nested inside a clickable.
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import TaskCard from '../TaskCard';
import { taskCard } from '../../test/harness';

describe('TaskCard structure', () => {
  it('navigates: the card body is a link to /tasks/:id', () => {
    render(
      <MemoryRouter>
        <TaskCard task={taskCard({ id: 't-nav', title: 'Nav probe' })} />
      </MemoryRouter>,
    );
    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('href', '/tasks/t-nav');
    expect(screen.getByText('Nav probe')).toBeInTheDocument();
  });

  it('renders the actions slot OUTSIDE the card link (no nested interactive)', () => {
    render(
      <MemoryRouter>
        <TaskCard
          task={taskCard({ id: 't-act', title: 'Action probe' })}
          actions={<button type="button" aria-label="Delete task: Action probe">Delete</button>}
        />
      </MemoryRouter>,
    );
    const link = screen.getByRole('link');
    const action = screen.getByRole('button', { name: 'Delete task: Action probe' });
    // the action must not be a descendant of the card link
    expect(link.contains(action)).toBe(false);
    expect(action.closest('a')).toBeNull();
  });

  it('renders no action element when none is provided', () => {
    render(
      <MemoryRouter>
        <TaskCard task={taskCard({ id: 't-plain', title: 'Plain probe' })} />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
