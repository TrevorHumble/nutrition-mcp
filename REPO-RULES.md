# REPO-RULES.md

The nutrition server's own rules. `CLAUDE.md` imports `AGENTS.md` first, then this file. A governance sync never overwrites it.

## What this repo is

An MCP server, in Python, that lets Claude look up foods, keep a log of what the owner eats, and grade each day against the owner's goals. The log lives on the owner's own computer.

## Private data

The food log and the goals are the owner's health data. They stay in the local database. A food search sends only the food's name to the outside service. No log line, goal or total ever leaves the computer.

## Checks

Python code is tested with `pytest` in the `core` CI job. The shared checks run in the `build` job.
