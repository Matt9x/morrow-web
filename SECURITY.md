# Security

For a suspected vulnerability, use private vulnerability reporting in the Security tab if available. If unavailable, request a private contact method without sharing details. Public issues are for redacted travel scenarios and ordinary bugs.

The static demonstration stores trips in browser IndexedDB. The self-hosted API binds to loopback by default. Explicit LAN deployments require the documented instance code and host restrictions; use HTTPS for remote deployments. Optional browser connections store credentials in plaintext localStorage for this origin. Any script with access to this origin can read them. Use a trusted origin and profile, restrict credentials and quotas with each provider, and clear local keys after use. The connection test and live requests send credentials directly to their respective providers. The model receives the prompt, travel requirements and planning context. Map requests include search terms or coordinates. Switching to a configured Fastify gateway uses the gateway's own credentials. Trip JSON backups contain booking details and exclude connection settings.

Browser storage is subject to the security of the operating system and browser profile. Protect your own backup files. Please keep credentials, original prompts, private locations and trip documents out of public reports.
