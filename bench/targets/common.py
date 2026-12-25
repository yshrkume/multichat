"""Names and places shared by the target scripts."""
import json
import os

LAB = os.path.expanduser("~/multichat-lab")
RELEASES = {
    "7.1.2": "27cb2b3e1b193b2d337db5042d648561ea268a3e25e5973df91d2ae8f08c3f4b",
    "7.2.3": "478842403c103837b3ba3bae4b9b86df1fb4f8f1da41dc642440ac1fdd51b5b0",
}


def slack_team():
    """The owner's Slack workspace, NAME in NAME.slack.com. It stays on this Mac, out of git."""
    try:
        with open(os.path.join(LAB, "services.json")) as f:
            return json.load(f)["slackTeam"]
    except FileNotFoundError:
        return "app"  # Slack's own page, enough to look at without signing in


def bundle_id(version):
    return "dev.yshrkume.multichat.ferdium-" + version.replace(".", "-")


def ferdium_app(version):
    """Ferdium offers to move itself unless a folder named Applications holds it."""
    return os.path.join(LAB, f"ferdium-{version}", "Applications", "Ferdium.app")
