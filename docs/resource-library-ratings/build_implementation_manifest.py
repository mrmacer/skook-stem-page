#!/usr/bin/env python3
"""Build the single local implementation manifest from the calibrated slate."""

from __future__ import annotations

import json
from pathlib import Path


OUT = Path(__file__).resolve().parent
SLATE = OUT / "FINAL_OWNER_APPROVAL_SLATE.json"
MANIFEST = OUT / "IMPLEMENTATION_MANIFEST.json"


def main() -> None:
    payload = json.loads(SLATE.read_text())
    rows = []
    for record in payload["records"]:
        existing = record["existingRating"]
        selected = existing if existing is not None else record["calibratedRating"]
        is_existing = existing is not None
        is_ready = record["reviewStatus"] == "Proposed — Ready for Owner Review"
        if is_existing:
            approval = "Existing owner-approved baseline"
            publication = "Published STEELS baseline" if record["library"] == "STEELS" else "Owner-approved AI baseline; publication state retained"
        elif is_ready:
            approval = "Calibrated proposal; awaiting owner approval"
            publication = "Release candidate only; not published"
        elif record["reviewStatus"] == "Planned / Unbuilt":
            approval = "Planned / unbuilt; not selected"
            publication = "Unrated and not published"
        else:
            approval = "Held; insufficient evidence for publication"
            publication = "Unrated and not published"
        rationale = record["rationale"] if selected is not None else None
        if record["calibrationDisposition"] == "Suggested score revision":
            reason = record["calibrationReason"].replace("Reduce to 3/5 because ", "", 1).replace("retained at 4/5", "retained as stronger alternatives").rstrip(".")
            rationale = f"Useful for {record['audience']} because {record['practicalUseCase']} It is rated 3/5 because {reason}."
        rows.append({
            "library": record["library"],
            "canonicalId": record["resourceId"],
            "resourceTitle": record["title"],
            "previousPublishedRating": existing if record["library"] == "STEELS" and existing is not None else None,
            "previousOwnerApprovedRating": existing,
            "calibratedRatingSelected": selected,
            "rationale": rationale,
            "intendedAudience": record["audience"] if selected is not None else None,
            "editorialReviewDate": record["sourceInspectionDate"] if not is_existing and selected is not None else record["sourceInspectionDate"],
            "evidenceReferences": record["sourceReferences"],
            "evidenceConfidence": record["evidenceConfidence"],
            "approvalStatus": approval,
            "publicationStatus": publication,
            "researchStatus": record["reviewStatus"],
            "calibrationDisposition": record["calibrationDisposition"],
            "calibrationReason": record["calibrationReason"],
            "sourceRecord": record["resourceId"],
        })
    selected = [r for r in rows if r["calibratedRatingSelected"] is not None]
    assert len(rows) == 138
    assert len(selected) == 128
    assert sum(r["previousOwnerApprovedRating"] is not None for r in rows) == 32
    assert sum(r["previousPublishedRating"] is not None for r in rows) == 9
    assert sum(r["calibrationDisposition"] == "Suggested score revision" for r in rows) == 13
    MANIFEST.write_text(json.dumps({
        "schemaVersion": 1,
        "purpose": "Single local implementation manifest for the 128-rating release candidate. It is not a public dataset and does not publish ratings.",
        "sourceSlate": "FINAL_OWNER_APPROVAL_SLATE.json",
        "selectedRatingCount": len(selected),
        "records": rows,
    }, indent=2, ensure_ascii=False) + "\n")
    print(f"Implementation manifest generated: {len(rows)} records, {len(selected)} selected ratings.")


if __name__ == "__main__":
    main()
