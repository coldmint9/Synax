import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { DatePicker } from './DatePicker';

function renderPicker(props: Partial<ComponentProps<typeof DatePicker>> = {}) {
  const onChange = vi.fn();
  render(<DatePicker value="2026-11-07" onChange={onChange} aria-label="预计开始" {...props} />);
  return { onChange, trigger: screen.getByLabelText('预计开始') };
}

describe('DatePicker', () => {
  it('shows the value and picks a day from the current month', async () => {
    const user = userEvent.setup();
    const { onChange, trigger } = renderPicker();
    expect(trigger).toHaveTextContent('2026-11-07');

    await user.click(trigger);
    expect(screen.getByText('2026 年 11 月')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '2026年11月12日' }));
    expect(onChange).toHaveBeenCalledWith('2026-11-12');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('moves focus with arrow keys and selects with Enter', async () => {
    const user = userEvent.setup();
    const { onChange, trigger } = renderPicker();
    await user.click(trigger);

    const selected = screen.getByRole('button', { name: '2026年11月7日' });
    await waitFor(() => expect(selected).toHaveFocus());

    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('button', { name: '2026年11月8日' })).toHaveFocus();

    await user.keyboard('{Enter}');
    expect(onChange).toHaveBeenCalledWith('2026-11-08');
  });

  it('pages months without losing the calendar heading', async () => {
    const user = userEvent.setup();
    const { trigger } = renderPicker();
    await user.click(trigger);

    await user.click(screen.getByRole('button', { name: '下个月' }));
    expect(screen.getByText('2026 年 12 月')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '上个月' }));
    expect(screen.getByText('2026 年 11 月')).toBeInTheDocument();
  });

  it('disables days outside the allowed range', async () => {
    const user = userEvent.setup();
    const { trigger } = renderPicker({ value: '2026-11-10', min: '2026-11-08' });
    await user.click(trigger);

    expect(screen.getByRole('button', { name: '2026年11月7日' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '2026年11月8日' })).toBeEnabled();
  });

  it('clears the value and closes', async () => {
    const user = userEvent.setup();
    const { onChange, trigger } = renderPicker();
    await user.click(trigger);

    await user.click(screen.getByRole('button', { name: '清除' }));
    expect(onChange).toHaveBeenCalledWith('');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  
  it('keeps the animated panel inside the positioned layer', async () => {
    const user = userEvent.setup();
    const { trigger } = renderPicker();
    await user.click(trigger);

    const panel = screen.getByRole('dialog');
    expect(panel.parentElement?.style.position).toBe('absolute');
    expect(panel.getAttribute('style') ?? '').not.toContain('translate');
  });

  it('closes on Escape and returns focus to the field', async () => {
    const user = userEvent.setup();
    const { trigger } = renderPicker();
    await user.click(trigger);
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(trigger).toHaveFocus();
  });
});
