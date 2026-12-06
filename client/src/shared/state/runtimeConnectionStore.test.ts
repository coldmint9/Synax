import { beforeEach, expect, it } from 'vitest';
import { useRuntimeConnectionStore } from './runtimeConnectionStore';

beforeEach(() => useRuntimeConnectionStore.setState({ sessions: {}, stalled: {} }));

it('keeps a stalled stream flagged until the transport proves it recovered', () => {
  useRuntimeConnectionStore.getState().set('s', 'reconnecting');
  useRuntimeConnectionStore.getState().setStalled('s', true);
  expect(useRuntimeConnectionStore.getState().stalled.s).toBe(true);

  
  const before = useRuntimeConnectionStore.getState();
  useRuntimeConnectionStore.getState().setStalled('s', true);
  expect(useRuntimeConnectionStore.getState()).toBe(before);

  
  useRuntimeConnectionStore.getState().set('s', 'connected');
  expect(useRuntimeConnectionStore.getState().stalled.s).toBeUndefined();
  expect(useRuntimeConnectionStore.getState().sessions.s).toBe('connected');
});

it('drops both the transport state and the stall when a session closes', () => {
  useRuntimeConnectionStore.getState().set('s', 'reconnecting');
  useRuntimeConnectionStore.getState().setStalled('s', true);
  useRuntimeConnectionStore.getState().remove('s');
  expect(useRuntimeConnectionStore.getState().sessions.s).toBeUndefined();
  expect(useRuntimeConnectionStore.getState().stalled.s).toBeUndefined();
});
