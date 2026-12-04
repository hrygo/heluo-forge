# Expert Agents

Browse cloud experts authorized by your organization and choose which ones you can @ in chat. Requires an enterprise account, installed in the same profile as the enterprise foundation.

## Features

- **Expert directory**: lists the cloud experts your organization authorizes, with name and responsibility.
- **My experts**: enable or disable candidates per person; everything starts disabled, and a failed save stays pending instead of reporting success.
- **Sign-in and isolation**: every access re-checks the enterprise identity; without it the directory is refused with sign-in guidance rather than partial content.
- **Change notices**: the directory follows same-origin invalidation notices and refreshes accordingly.

## Usage

The entry lives under Settings → Expert Agents. Three switches default to off: the management entry (`managementEnabled`), the read-only mentions projection (`isolatedMentionsPreviewEnabled`) and dispatch (`dispatchEnabled`). While the management entry is off the page states it is not open; @-mention delegation is not enabled in this release, so only personal candidates can be maintained here. Dispatch additionally requires a host policy that decides on the outbound action and content, and new tasks are refused when it is missing.