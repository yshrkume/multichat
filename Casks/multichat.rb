cask "multichat" do
  version "0.8.1"
  sha256 "caabcf829ce23e448be7d47a57041b2bbeae61fdd087d42ba6cf00271e26fe75"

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
