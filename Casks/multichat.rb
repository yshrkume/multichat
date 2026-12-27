cask "multichat" do
  version "0.6.0"
  sha256 "7c79d7d69d1361a370e9e7dc669f2469db6a3d41767dd4b327a7bbb74db4ad72"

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
