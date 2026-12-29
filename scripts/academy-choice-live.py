"""Opt-in live OCR and choice-equivalence acceptance using only synthetic ink."""

import argparse
import base64
import json
from pathlib import Path
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "gateway"))
from server import Provider, fill_context, validate_png


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cases", type=Path, help="JSON manifest beside generated synthetic PNGs")
    args = parser.parse_args()
    cases = json.loads(args.cases.read_text(encoding="utf-8"))
    provider = Provider(use_openai=False)
    if not provider.ready:
        raise SystemExit("The configured vision provider is unavailable")
    if not isinstance(cases, list) or not 1 <= len(cases) <= 60:
        raise SystemExit("Invalid isolated case manifest")
    passed = 0
    directory = args.cases.resolve().parent

    def read_png(name):
        image = (directory / name).resolve()
        if image.parent != directory or image.suffix.lower() != ".png":
            raise ValueError("Only synthetic PNGs beside the manifest are accepted")
        png = "data:image/png;base64," + base64.b64encode(image.read_bytes()).decode("ascii")
        validate_png(png)
        return png

    try:
        for case in cases:
            png = read_png(case.get("primaryFile", case["file"]))
            review = read_png(case["reviewFile"]) if case.get("reviewFile") else None
            field = {"id": "s1", "format": "choice", "current": "", "options": case["options"],
                     "optionLabels": case["labels"]}
            context = fill_context({"question": case.get("question", "Select the equivalent written result. [[s1]]"),
                                    "fields": [field], "targetIds": ["s1"]})
            trace = {}
            start = time.monotonic()
            try:
                # Expected values are never included in the provider request or matcher.
                result = provider.recognize_fields(png, context, calculation=case.get("calculation", False),
                                                   trace=trace, decimal_places=case.get("decimalPlaces"), review_png=review,
                                                   review_layout=case.get("reviewLayout"))
                answers = result.get("answers", [])
                selected = answers[0]["value"] if len(answers) == 1 else None
                correct = (result.get("status") == "clarify" if case["expected"] is None else
                           result.get("status") == "ready" and selected == case["expected"])
                row = {"file": case["file"], "status": result.get("status"), "selected": selected,
                       "expected": case["expected"], "correct": correct, "reading": trace.get("reading"),
                       "review": trace.get("choiceReview"), "ms": round((time.monotonic() - start) * 1000)}
            except Exception as error:
                row = {"file": case["file"], "correct": False, "error": type(error).__name__}
            print(json.dumps(row, ensure_ascii=False), flush=True)
            passed += row["correct"]
    finally:
        if provider.connections is not None:
            provider.connections.close()
    print(json.dumps({"model": provider.model, "passed": passed, "total": len(cases)}), flush=True)
    return 0 if passed == len(cases) else 1


if __name__ == "__main__":
    sys.exit(main())
