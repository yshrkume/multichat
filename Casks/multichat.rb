cask "multichat" do
  version "0.4.3"
  sha256 "76396b7566007066370688bb384faa9736aafe813b9139025928ce2415498296"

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
