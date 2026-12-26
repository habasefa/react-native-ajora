<div align="center">

# Ajora

**AI agent chat for React Native and Expo, from the screen to the server.**

<img src="https://raw.githubusercontent.com/habasefa/ajora/master/media/chat.png" alt="Ajora chat on Android: a question and a formatted answer" width="360" />

</div>

> Ajora follows [semantic versioning](https://semver.org): a change that can break
> your app only comes in a major version. The changelogs list every change.

| Package                                        | What it does                                                        |
| ---------------------------------------------- | ------------------------------------------------------------------- |
| [`@ajora/react-native`](packages/react-native) | Chat UI, hooks and tools for your app. Was `react-native-ajora`.    |
| [`@ajora/server`](packages/server)             | Runs your agents, streams their answers, keeps chats to their owner |
| [`@ajora/postgres`](packages/postgres)         | Keeps those chats in Postgres, shared by all your servers           |

They talk [AG-UI](https://docs.ag-ui.com/), an open protocol, so each side also
works alone: the app with any CopilotKit-compatible runtime, the server with any
AG-UI client.

## Start here

1. [Set up the server](packages/server/README.md) with your agent.
2. [Add the chat to your app](docs/getting-started.md).
3. [Customize the chat](docs/chat-ui.md), or browse [all guides](docs/README.md).

The [example app](example-app) is the smallest complete setup of the app side.

## Contributing

Issues and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). Report
security problems as [SECURITY.md](SECURITY.md) describes.

## License

[MIT](LICENSE) © [Habtamu Asefa](https://github.com/habasefa)
