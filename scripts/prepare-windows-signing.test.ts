import { afterEach, expect, it, vi } from "vitest";
import {
  defaultWindowsPublisher,
  signingInputs,
  windowsPowerShellModulePath,
} from "./prepare-windows-signing.js";

afterEach(() => vi.unstubAllEnvs());

it("brands newly generated identities without changing existing publishers", () => {
  expect(defaultWindowsPublisher).toBe("Synax Team");
});

it("accepts a complete persistent signing identity", () => {
  expect(signingInputs({
    SYNAX_WINDOWS_PUBLISHER: "CN=Existing Publisher",
    CSC_LINK: "C:\\signing\\existing.pfx",
    CSC_KEY_PASSWORD: "secret",
  })).toEqual({
    publisher: "CN=Existing Publisher",
    pfxPath: "C:\\signing\\existing.pfx",
    password: "secret",
  });
});

it("rejects a partial signing identity", () => {
  expect(() => signingInputs({ CSC_LINK: "certificate.pfx" })).toThrow(
    "CSC_LINK, CSC_KEY_PASSWORD, and SYNAX_WINDOWS_PUBLISHER",
  );
});

it("keeps PowerShell 7 module roots out of the Windows PowerShell child", () => {
  expect(windowsPowerShellModulePath([
    "H:\\Documents\\PowerShell\\Modules",
    "C:\\Program Files\\PowerShell\\Modules",
    "C:\\Program Files\\PowerShell\\7\\Modules",
    "H:\\Documents\\WindowsPowerShell\\Modules",
    "C:\\Program Files\\WindowsPowerShell\\Modules",
    "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules",
  ].join(";"))).toBe([
    "H:\\Documents\\WindowsPowerShell\\Modules",
    "C:\\Program Files\\WindowsPowerShell\\Modules",
    "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules",
  ].join(";"));
});

it("allows unsigned preview builds without signing inputs", () => {
  expect(signingInputs({})).toBeNull();
});

