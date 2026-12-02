# Several accounts of one harness

Lanework can run Claude Code or Codex with more than one login. Each extra
login is an **instance**: a harness of its own, named after its base harness
and the label you give it, such as **Claude Code - Personal**. The harness you
had before you added any is the default instance and keeps its plain name,
**Claude Code**.

You add one in **Settings › Harness › Add harness**: pick the base harness,
give it a label, then sign in in Terminal. Each conversation picks which
instance it runs on. New conversations start on the instance you picked last.
There is no app-wide "active" account.

## We do not recommend it

Running several accounts of one provider may break that provider's terms,
for example to get around usage limits. Read your provider's terms before you
add a second account, and only add one you are allowed to use this way (a
personal account next to a work account your employer gave you, for
example).

- Anthropic: [Consumer Terms of Service](https://www.anthropic.com/legal/consumer-terms)
  and [Usage Policy](https://www.anthropic.com/legal/aup)
- OpenAI: [Terms of Use](https://openai.com/policies/terms-of-use/)

Lanework never moves a conversation to another account for you, and never
suggests one when a quota runs low.

## What instances share, and what they do not

Shared between all instances of a harness:

- your chats and their history, so a conversation started on one can go on
  with another
- the harness's settings, instructions, MCP servers and plugins

Not shared:

- the login. Each instance signs in on its own and has its own quota.

## Move a conversation to another instance

Open the conversation and pick another instance in the picker beside the
model. Lanework asks first, then restarts the conversation with that login and
resumes it. Its messages stay.

## Remove an instance

Go to **Settings › Harness**, open the harness, and choose **… › Remove…** on
the instance's row. This deletes only Lanework's copy of that login. Your
chats and settings stay, and a conversation that ran on it goes on with the
default instance. The default instance cannot be removed.
