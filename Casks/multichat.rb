cask "multichat" do
  version "0.5.2"
  sha256 "df055a57435778180b421979e1a97acf979c14d47c9ead647adc64158aed2968"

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
