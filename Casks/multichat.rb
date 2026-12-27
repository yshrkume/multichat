cask "multichat" do
  version "0.5.1"
  sha256 "5f442330e2612aef37a741853aa0f6c1ba195da67055c23e51d4888a826640c2"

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
