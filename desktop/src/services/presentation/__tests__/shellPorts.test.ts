import { expect, it, vi } from 'vitest';
import * as dom from '../dom.js';
import * as projectBar from '../shell_projectBar.js';
import * as statusBar from '../shell_statusBar.js';

it('keeps the current viewport when a previous owner releases the same element', () => {
  const original = dom.container;
  const port = { container: document.createElement('div') };
  const first = dom.bind(port);
  const second = dom.bind(port);
  try {
    first();
    expect(dom.container).toBe(port.container);
    second();
    expect(dom.container).toBe(port.container);
  } finally {
    second();
    first();
  }
  expect(dom.container).toBe(original);
});

it('restores the owners of the project and status bar callbacks', () => {
  const originalProjectTitle = projectBar.refreshNavigatorTitle;
  const originalIfcStatus = statusBar.setIfcStatus;
  const project = { refreshNavigatorTitle: vi.fn(), setProjectIdentity: vi.fn() };
  const status = {
    popBusy: vi.fn(),
    pushBusy: vi.fn(),
    resetStatusRight: vi.fn(),
    setConnectionStatus: vi.fn(),
    setDeviceStatus: vi.fn(),
    setIfcStatus: vi.fn(),
    setSelectionStatus: vi.fn(),
  };
  const firstProject = projectBar.bind(project);
  const firstStatus = statusBar.bind(status);
  const secondProject = projectBar.bind({ ...project, refreshNavigatorTitle: vi.fn() });
  const secondStatus = statusBar.bind({ ...status, setIfcStatus: vi.fn() });
  secondProject();
  secondStatus();
  try {
    expect(projectBar.refreshNavigatorTitle).toBe(project.refreshNavigatorTitle);
    expect(statusBar.setIfcStatus).toBe(status.setIfcStatus);
  } finally {
    firstProject();
    firstStatus();
  }
  expect(projectBar.refreshNavigatorTitle).toBe(originalProjectTitle);
  expect(statusBar.setIfcStatus).toBe(originalIfcStatus);
});
