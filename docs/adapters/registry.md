# Community adapter registry (roadmap item 256)

OpenBurrow ships built-in adapters, and any third-party adapter still loads through
the existing custom-adapter trust gate (`OPENBURROW_CUSTOM_ADAPTER_DIR` and
`adapter_trust_policy`). The registry is a discovery manifest, not an auto-installer:
nothing from it is executed or imported just because it is listed.

## Manifest format

Host a small JSON document and point `adapter_registry_url` (or
`burrow adapters registry --url <URL>`) at it:

```json
{
  "schema_version": 1,
  "adapters": [
    {
      "name": "my-harness",
      "module": "my_harness_adapter:MyHarnessAdapter",
      "description": "Short description of the harness.",
      "homepage": "https://example.com/my-harness",
      "version_pin": "my-harness=1.2.3"
    }
  ]
}
```

Fields:

| Field | Required | Meaning |
| --- | --- | --- |
| `name` | yes | Registry name; entries without one are ignored. |
| `module` | recommended | `module:Class` entrypoint, same shape as a custom adapter. |
| `description` | no | One-line summary shown by `burrow adapters registry`. |
| `homepage` | no | Project or documentation URL. |
| `version_pin` | no | `binary=version` pin honoured by `HarnessAdapter.healthcheck()`. |

## Use

```bash
burrow adapters registry
burrow adapters registry --url https://example.com/openburrow-adapters.json
```

The command lists built-in adapters alongside manifest entries and reports fetch
errors in `--json` output rather than crashing. Actually running a community
adapter requires copying it into the custom adapter directory and passing the trust
prompt.
