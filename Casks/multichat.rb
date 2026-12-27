cask "multichat" do
  version "0.7.0"
  sha256 "3a5f867759fe8ebf72942d5cd934bd4e772399e58d639c02bc74c2017cd10967"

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
