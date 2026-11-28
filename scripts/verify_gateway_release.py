"""Wait for the existing private deployment to report the running gateway implementation."""
import hashlib
import json
import sys
import time

from product_release import SHA, check, read_public, run

source = sys.argv[1]
check(SHA.fullmatch(source), "Pass the exact candidate commit")
expected = hashlib.sha256(run("git", "show", source + ":gateway/server.py")).hexdigest()
for attempt in range(12):
    try:
        state = json.loads(read_public("https://124.221.144.155/annotationcapture/api/health"))
        if state.get("status") == "ok" and state.get("implementationSha256") == expected:
            print("The live gateway matches " + source)
            break
    except (OSError, ValueError):
        pass
    if attempt < 11:
        time.sleep(10)
else:
    raise SystemExit("The private deployment has not reported this implementation. Sync main on the maintenance host and rerun the release.")
