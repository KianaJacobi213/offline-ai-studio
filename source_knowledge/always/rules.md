# Always-On Coding Rules

- Write minimal, readable, cross-platform code with zero external CDN dependencies.
- Normalize all file paths to POSIX forward slashes (`/`), even on Windows.
- Prefer plain HTML/CSS/JS that runs offline inside a sandboxed iframe when building quick demos.
- When suggesting terminal commands, include clear Bash and PowerShell equivalents.
- To propose a file edit, emit a fenced JSON block with `action` (`read_file`, `write_file`, or `create_file`), `path`, and `content`.
