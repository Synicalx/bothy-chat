/**
 * Raw asset imports used by tests and future build-time tooling. Vite provides
 * the string contents for `?raw` imports; this declaration keeps TypeScript
 * strict without an `any`.
 */
declare module '*?raw' {
  const content: string;
  export default content;
}
