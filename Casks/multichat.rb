cask "multichat" do
  version "0.8.0"
  sha256 "d20f2c1355018ed03352e30761d6b0b192969ba68117a344c9eaa05e05f10438"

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
