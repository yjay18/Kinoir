"""One text turn in a disposable, tool-free Google Antigravity SDK session."""
import asyncio
import json
import os
import sys
from google.antigravity import Agent, CapabilitiesConfig, LocalAgentConfig
from google.antigravity.types import BudgetConfig, Text


def configuration(request):
    return LocalAgentConfig(
        api_key=request["key"],
        model=request.get("model") or None,
        system_instructions=request["system"],
        app_data_dir=os.getcwd(),
        workspaces=[os.getcwd()],
        capabilities=CapabilitiesConfig(enabled_tools=[], enable_subagents=False),
        budget_config=BudgetConfig(max_model_calls=1, max_output_tokens=4096),
    )


async def main():
    request = json.load(sys.stdin)
    async with Agent(configuration(request)) as agent:
        response = await agent.chat(json.dumps(request["turns"], ensure_ascii=False))
        async for part in response.chunks:
            if isinstance(part, Text) and part.text:
                print(json.dumps(part.text), flush=True)


if __name__ == "__main__":
    asyncio.run(main())
