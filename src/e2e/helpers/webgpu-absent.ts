import type { BrowserContext } from "@playwright/test";

/**
 * Simulates a machine WITHOUT WebGPU for the server-placement contract specs.
 *
 * Why this exists: the agentic page picks its inference placement by physical
 * probe — WebGPU present means the browser brain boots, absent means the
 * server wire carries the turn. Harness browsers run headed on a machine
 * with a real GPU, so localhost (a secure context) honestly probes positive
 * and every spec would exercise browser placement. The specs that consume
 * this fixture measure the SERVER WIRE contract — the scripted brain, the
 * tool loop, the SSE frames — so they must run on a simulated machine that
 * physically lacks the capability. This shadows `navigator.gpu` before any
 * page script executes: the product code path is untouched (same probe,
 * same fallback), only the hardware truth of the test machine is fixed.
 * It is a fixture of the environment, never a product-side gate.
 */
export async function simulateMachineWithoutWebGPU(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    Object.defineProperty(window.navigator, "gpu", {
      get: () => undefined,
      configurable: true,
    });
  });
}
