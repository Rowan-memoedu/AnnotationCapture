"""Wait for the existing private deployment to report the running gateway implementation."""
import sys
import time

from product_release import SHA, check, gateway_ready

source = sys.argv[1]
check(SHA.fullmatch(source), "Pass the exact candidate commit")
if "--state" in sys.argv[2:]:
    print("ready" if gateway_ready(source) else "pending")
    sys.exit(0)
for attempt in range(12):
    try:
        if gateway_ready(source):
            print("The live gateway matches " + source)
            break
    except (OSError, ValueError):
        pass
    if attempt < 11:
        time.sleep(10)
else:
    raise SystemExit("The private deployment has not reported this implementation. Sync main on the maintenance host and rerun the release.")
