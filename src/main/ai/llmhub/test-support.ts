/** Test support for LLM Hub (not part of the app). */

/** A `ServerStatus` as LLM Hub sends it, with the fields Dainamo must never show. */
export function serverStatus(
  id: string,
  name: string,
  fields: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    config: {
      id,
      name,
      model_path: '/Users/me/models/private.gguf',
      host: '127.0.0.1',
      port: 8080,
      env_vars: { HF_TOKEN: 'hf_secret' },
      extra_args: '--api-key sk-secret',
    },
    running: false,
    pid: null,
    health: 'stopped',
    status_detail: null,
    command: ['llama-server', '-m', '/Users/me/models/private.gguf'],
    command_text: 'llama-server -m /Users/me/models/private.gguf',
    recent_output: ['loading /Users/me/models/private.gguf'],
    failure_summary: null,
    last_exit_code: null,
    ...fields,
  }
}
