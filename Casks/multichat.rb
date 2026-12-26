cask "multichat" do
  version "0.5.0"
  sha256 "73ba070ac82791d1bc8aaec866fbb3a10069c21dc37f62960896e0219039bbc9"

  url "https://github.com/yshrkume/multichat/releases/download/v#{version}/Multichat-#{version}-arm64.zip"
  name "Multichat"
  desc "Slack, Gmail, Chatwork, Discord and Messenger in one window"
  homepage "https://github.com/yshrkume/multichat"

  depends_on arch: :arm64
  depends_on macos: :golden_gate

  app "Multichat.app"

  uninstall quit: "com.yshrkume.multichat"

  zap trash: [
    "~/Library/Application Support/Multichat",
    "~/Library/Preferences/com.yshrkume.multichat.plist",
  ]
end
