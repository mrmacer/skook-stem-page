# Public Resource Ratings Source

`PUBLIC_RATINGS.json` is the public, canonical editorial overlay for the AI &
EdTech and STEELS resource libraries. It contains only stable resource IDs,
titles, ratings, rationales, intended audiences, and editorial review dates.

It does not contain research ledgers, provisional review decisions, evidence
notes, owner workflow data, credentials, or private educational information.

The two library generators load this file, validate exact ID coverage, and
regenerate the browser datasets. The runtime pages load only the generated
JavaScript copies; they never load files from this directory.

Current release coverage:

- AI & EdTech: 83 resources, 73 rated, 10 intentionally unrated
- STEELS: 56 resources, 55 rated, 1 intentionally unrated
- Combined: 139 resources, 128 rated, 11 intentionally unrated

Practical usefulness ratings are contextual editorial assessments. They are
not classroom-outcome evidence, community votes, district approval, or an
endorsement. Privacy, safety, access, age, account, and district-review
disclosures remain part of each library's resource record.

Regenerate from the repository root with:

```sh
python3 -B docs/ai-edtech-library-data/build_dataset.py
python3 -B docs/steels-library-data/build_dataset.py
```
