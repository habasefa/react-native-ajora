# Changelog

All notable changes to `@ajora/postgres` will be documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [1.0.0] - 2026-12-26

The first stable release, for `@ajora/server` 1.x. Nothing else breaks when you
update from 0.1.2.

### Fixed

- An answer that was regenerated is replaced in the stored chat. Before, opening
  the chat again showed both answers. A new attempt that produces nothing leaves
  the old answer in place.

## [0.1.2] - 2026-12-26

### Added

- `fallbackMessage` receives the run and may return nothing, so that only apps
  too old to show an error are sent a text in its place.

## [0.1.1] - 2026-12-25

- The npm page links to the source. No change to the code.

## [0.1.0] - 2026-12-25

First release: chats kept in Postgres for `@ajora/server`.
