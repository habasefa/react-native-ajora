# Changelog

All notable changes to `@ajora/server` will be documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [0.3.0] - 2026-12-27

### Added

- The history for AG-UI 1.x clients says when reasoning began and ended, in the
  `metadata` of the message.

### Changed

- A stream starts with a heartbeat, so that the app knows to expect them and
  notices a dead connection.

### Fixed

- An answer that was regenerated is replaced in the stored chat. Before, opening
  the chat again showed both answers. A new attempt that produces nothing leaves
  the old answer in place.

## [0.1.2] - 2026-12-26

### Fixed

- Proxies are told not to compress answers. Compression could hold back the end
  of a large event, such as a tool result, until the next event came.
- A client that leaves before its answer starts no longer causes the error
  `ERR_STREAM_UNABLE_TO_PIPE`.

## [0.1.1] - 2026-12-25

- The npm page links to the source, and the guide names `@ajora/react-native`.
  No change to the code.

## [0.1.0] - 2026-12-25

First release: the server for `@ajora/react-native`.
