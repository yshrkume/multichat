cask "multichat" do
  version "0.8.2"
  sha256 "1a2e3dd0b7a377eec5c2363834e2ddeb9ef98f5d349a3dd7496050cd216df0c6"

  url "https://github.com/yshrkume/multichat/releases/download/v#{version}/Multichat-#{version}-arm64.zip"
  name "Multichat"
  desc "Slack, Gmail, Chatwork, Discord and Messenger in one window"
  homepage "https://github.com/yshrkume/multichat"

  auto_updates true
  depends_on arch: :arm64
  depends_on macos: :golden_gate

  app "Multichat.app"

  uninstall launchctl: "com.yshrkume.multichat.ShipIt",
            quit:      "com.yshrkume.multichat"

  zap trash: [
    "~/Library/Application Support/Multichat",
    "~/Library/Caches/com.yshrkume.multichat.ShipIt",
    "~/Library/Preferences/com.yshrkume.multichat.plist",
  ]
end
