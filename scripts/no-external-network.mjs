// Test-only guard. Each real provider test must explicitly replace fetch with a fixture.
const rejectNetwork=async()=>{throw new Error('EXTERNAL_NETWORK_DISABLED_IN_TESTS');};
globalThis.fetch=rejectNetwork;
